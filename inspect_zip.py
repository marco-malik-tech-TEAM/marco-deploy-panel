#!/usr/bin/env python3
import ast
import json
import re
import stat
import subprocess
import sys
import zipfile

MAX_FILES = 500
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_TOTAL_BYTES = 100 * 1024 * 1024
MAX_RATIO = 200
TEXT_EXTENSIONS = {
    ".cjs", ".css", ".env", ".html", ".js", ".json", ".mjs", ".py",
    ".sh", ".toml", ".ts", ".tsx", ".txt", ".yaml", ".yml",
}
SECRET_PATTERNS = [
    re.compile(r"\b\d{6,}:[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"\bEA[A-Za-z0-9]{20,}\b"),
    re.compile(r"(?i)\b(?:api[_-]?key|access[_-]?token|bot[_-]?token)\s*[:=]\s*['\"]?[A-Za-z0-9_./+=:-]{16,}"),
]


def issue(kind, message, file=None, line=None):
    result = {"severity": kind, "message": message}
    if file:
        result["file"] = file
    if line is not None:
        result["line"] = line
    return result


def main(archive_path):
    errors = []
    warnings = []
    files = []
    source_files = {}
    total_size = 0

    try:
        archive = zipfile.ZipFile(archive_path)
    except (OSError, zipfile.BadZipFile):
        print(json.dumps({"error": "ZIP archive corrupt ya unsupported hai."}))
        return 0

    with archive:
        entries = archive.infolist()
        if not entries:
            errors.append(issue("error", "ZIP archive khaali hai."))
        if len(entries) > MAX_FILES:
            errors.append(issue("error", f"Archive mein {MAX_FILES} se zyada entries hain."))
            entries = entries[:MAX_FILES]

        seen = set()
        for item in entries:
            name = item.filename.replace("\\", "/")
            parts = name.split("/")
            mode = item.external_attr >> 16
            if len(name) > 512:
                errors.append(issue("error", "Archive path 512 character limit se lamba hai."))
                continue
            if name.startswith("/") or re.match(r"^[A-Za-z]:", name) or ".." in parts:
                errors.append(issue("error", "Unsafe archive path reject kiya gaya.", name))
                continue
            if stat.S_ISLNK(mode):
                errors.append(issue("error", "Archive mein symbolic link reject kiya gaya.", name))
                continue
            if item.flag_bits & 0x1:
                errors.append(issue("error", "Encrypted ZIP entries supported nahi hain.", name))
                continue
            if name in seen:
                errors.append(issue("error", "Duplicate archive path reject kiya gaya.", name))
                continue
            seen.add(name)
            if item.is_dir():
                continue
            if item.file_size > MAX_FILE_BYTES:
                errors.append(issue("error", f"File {MAX_FILE_BYTES // (1024 * 1024)} MB limit se badi hai.", name))
                continue
            total_size += item.file_size
            if total_size > MAX_TOTAL_BYTES:
                errors.append(issue("error", "Uncompressed project 100 MB limit se bada hai."))
                break
            if item.file_size and item.compress_size == 0:
                errors.append(issue("error", "Suspicious compressed entry reject ki gayi.", name))
                continue
            if item.compress_size and item.file_size / item.compress_size > MAX_RATIO:
                errors.append(issue("error", "Suspicious compression ratio reject ki gayi.", name))
                continue

            files.append(name)
            extension = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
            if extension in TEXT_EXTENSIONS and item.file_size <= MAX_FILE_BYTES:
                try:
                    source_files[name] = archive.read(item).decode("utf-8")
                except (UnicodeDecodeError, RuntimeError, zipfile.BadZipFile):
                    warnings.append(issue("warning", "Text file UTF-8 mein parse nahi hui; content inspect nahi hua.", name))

    if errors and any("Unsafe archive path" in item["message"] for item in errors):
        result = {"valid": False, "files": files, "errors": errors, "warnings": warnings, "checks": []}
        print(json.dumps(result, ensure_ascii=False))
        return 0

    checks = []
    package_files = [name for name in source_files if name.rsplit("/", 1)[-1] == "package.json"]
    if package_files:
        for name in package_files:
            try:
                package = json.loads(source_files[name])
                if name.count("/") <= 1:
                    scripts = package.get("scripts", {})
                    if not isinstance(scripts, dict):
                        errors.append(issue("error", "package.json ka scripts field object hona chahiye.", name))
                    elif not scripts.get("start"):
                        warnings.append(issue("warning", "package.json mein start script nahi mila.", name))
                checks.append({"name": "package.json JSON syntax", "status": "passed", "file": name})
            except (json.JSONDecodeError, AttributeError):
                errors.append(issue("error", "package.json valid JSON nahi hai.", name))
                checks.append({"name": "package.json JSON syntax", "status": "failed", "file": name})
    else:
        warnings.append(issue("warning", "package.json nahi mila; project ka runtime detect nahi hua."))
    if not any(name.endswith((".js", ".mjs", ".cjs", ".py")) for name in source_files):
        warnings.append(issue("warning", "Supported JavaScript/Python source file nahi mili; syntax validation nahi hui."))

    for name, content in source_files.items():
        extension = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
        if extension == ".py":
            try:
                ast.parse(content, filename=name)
                checks.append({"name": "Python syntax", "status": "passed", "file": name})
            except SyntaxError as exc:
                errors.append(issue("error", f"Python syntax error: {exc.msg}", name, exc.lineno))
                checks.append({"name": "Python syntax", "status": "failed", "file": name})
        elif extension in {".js", ".mjs", ".cjs"}:
            command = ["node", "--check", "-"]
            if extension == ".mjs":
                command = ["node", "--check", "--input-type=module", "-"]
            try:
                parsed = subprocess.run(
                    command, input=content, capture_output=True, text=True,
                    timeout=5, check=False,
                )
                if parsed.returncode == 0:
                    checks.append({"name": "JavaScript syntax", "status": "passed", "file": name})
                else:
                    detail = parsed.stderr.strip().splitlines()
                    errors.append(issue("error", "JavaScript syntax error: " + (detail[-1] if detail else "parse failed"), name))
                    checks.append({"name": "JavaScript syntax", "status": "failed", "file": name})
            except (OSError, subprocess.TimeoutExpired):
                warnings.append(issue("warning", "JavaScript syntax checker unavailable or timed out.", name))

        if extension in TEXT_EXTENSIONS:
            for line_number, line in enumerate(content.splitlines(), start=1):
                if any(pattern.search(line) for pattern in SECRET_PATTERNS):
                    errors.append(issue("error", "Possible credential source file mein mila; value hide ki gayi. Secret ko revoke karke provider settings mein naya secret set karein.", name, line_number))

    result = {
        "valid": not errors,
        "files": files[:100],
        "fileCount": len(files),
        "checks": checks,
        "errors": errors[:50],
        "warnings": warnings[:50],
        "note": "Static checks only: project files run nahi hui, Railway deploy trigger nahi hua.",
    }
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(json.dumps({"error": "Archive path missing."}))
        sys.exit(2)
    sys.exit(main(sys.argv[1]))
