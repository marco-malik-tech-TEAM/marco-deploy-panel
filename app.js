(() => {
  const tabs = [...document.querySelectorAll(".source-tab")];
  const repoPane = document.getElementById("repo-pane");
  const uploadPane = document.getElementById("upload-pane");
  const form = document.getElementById("source-form");
  const repoUrl = document.getElementById("repo-url");
  const zipInput = document.getElementById("project-zip");
  const fileName = document.getElementById("file-name");
  const error = document.getElementById("form-error");
  const toast = document.getElementById("toast");
  const dropzone = document.getElementById("dropzone");
  const report = document.getElementById("inspection-report");
  let activeSource = "repo";
  let toastTimer;

  function showToast(message) {
    toast.textContent = message;
    toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add("hidden"), 5000);
  }

  function setError(message) {
    error.textContent = message;
    error.classList.toggle("hidden", !message);
  }

  function fillList(id, entries, format) {
    const list = document.getElementById(id);
    const section = list.closest(".report-section");
    list.replaceChildren();
    section.classList.toggle("hidden", entries.length === 0);
    entries.forEach((entry) => {
      const item = document.createElement("li");
      item.textContent = format(entry);
      list.append(item);
    });
  }

  function showReport(data) {
    report.classList.remove("hidden");
    const title = document.getElementById("report-title");
    const icon = document.getElementById("report-status-icon");
    const note = document.getElementById("report-note");
    if (data.error) {
      title.textContent = "Inspection ruk gayi";
      icon.textContent = "!";
      icon.className = "report-icon failed";
      note.textContent = data.error;
    } else {
      const noSyntaxChecks = !(data.checks || []).length;
      title.textContent = data.valid
        ? noSyntaxChecks ? "Inspection complete · syntax check nahi hui" : `Static checks pass · ${data.fileCount} files`
        : "Issues mile · deployment verify nahi hua";
      icon.textContent = data.valid ? "✓" : "!";
      icon.className = `report-icon ${data.valid ? "passed" : "failed"}`;
      note.textContent = data.note || "ZIP ki static inspection hui; code execute ya deploy nahi hua.";
    }

    fillList("report-checks", data.checks || [], (item) =>
      `${item.status === "passed" ? "PASS" : "FAIL"} · ${item.name}${item.file ? ` · ${item.file}` : ""}`);
    fillList("report-errors", data.errors || [], (item) =>
      `${item.file || "Project"}${item.line ? `:${item.line}` : ""} · ${item.message}`);
    fillList("report-warnings", data.warnings || [], (item) =>
      `${item.file || "Project"}${item.line ? `:${item.line}` : ""} · ${item.message}`);
    fillList("report-files", (data.files || []).map((name) => ({ name })), (item) => item.name);
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      activeSource = tab.dataset.source;
      tabs.forEach((item) => {
        const selected = item === tab;
        item.classList.toggle("selected", selected);
        item.setAttribute("aria-selected", String(selected));
      });
      repoPane.classList.toggle("hidden", activeSource !== "repo");
      uploadPane.classList.toggle("hidden", activeSource !== "upload");
      setError("");
    });
  });

  document.getElementById("paste-button").addEventListener("click", async () => {
    if (!navigator.clipboard?.readText) {
      showToast("Clipboard access available nahi hai — repository URL paste karein.");
      return;
    }
    try {
      repoUrl.value = await navigator.clipboard.readText();
      repoUrl.focus();
    } catch {
      showToast("Clipboard read nahi ho saka. URL manually paste karein.");
    }
  });

  function setSelectedFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".zip")) {
      zipInput.value = "";
      fileName.textContent = "";
      fileName.classList.add("hidden");
      setError("Sirf .zip archive select karein.");
      return;
    }
    if (file.size === 0 || file.size > 25 * 1024 * 1024) {
      zipInput.value = "";
      fileName.textContent = "";
      fileName.classList.add("hidden");
      setError(file.size === 0 ? "ZIP file khaali hai." : "ZIP file 25 MB se chhoti honi chahiye.");
      return;
    }
    setError("");
    fileName.textContent = `${file.name} · ${(file.size / (1024 * 1024)).toFixed(1)} MB`;
    fileName.classList.remove("hidden");
  }

  zipInput.addEventListener("change", () => setSelectedFile(zipInput.files?.[0]));
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("dragging");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragging"));
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragging");
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    try {
      const transfer = new DataTransfer();
      transfer.items.add(file);
      zipInput.files = transfer.files;
      setSelectedFile(file);
    } catch {
      setError("Is browser mein drag-and-drop support nahi hai. Browse button use karein.");
    }
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    setError("");
    report.classList.add("hidden");
    if (activeSource === "repo") {
      let parsed;
      try {
        parsed = new URL(repoUrl.value.trim());
      } catch {
        setError("Valid GitHub repository URL enter karein.");
        repoUrl.focus();
        return;
      }
      if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" ||
          !/^\/[^/]+\/[^/]+\/?$/.test(parsed.pathname)) {
        setError("Sirf https://github.com/owner/repository format supported hai.");
        repoUrl.focus();
        return;
      }
      showReport({
        valid: true,
        fileCount: 0,
        note: "Sirf URL format check hua. GitHub source fetch aur Railway deployment is panel mein configured nahi hain.",
        warnings: [],
        errors: [],
        checks: [],
      });
      document.getElementById("report-title").textContent = "Repository URL format valid";
      return;
    }
    if (!zipInput.files?.length) {
      setError("Pehle project ZIP select karein.");
      return;
    }

    const file = zipInput.files[0];
    const button = form.querySelector('button[type="submit"]');
    const buttonText = button.childNodes[1];
    button.disabled = true;
    if (buttonText) buttonText.textContent = " ZIP scan ho rahi hai... ";
    fetch("/api/inspect-zip", {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: file,
    })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "ZIP inspect nahi ho saki.");
        showReport(result);
      })
      .catch((requestError) => {
        setError(requestError.message || "Inspection server se connect nahi ho saka. npm start se panel chalayein.");
      })
      .finally(() => {
        button.disabled = false;
        if (buttonText) buttonText.textContent = " Source check karein ";
      });
  });
})();
