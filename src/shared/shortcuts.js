// The browser owns assignments, including user edits and unassigned commands.
(async () => {
  const labels = document.querySelectorAll('kbd[data-command]');
  try {
    const commands = await chrome.commands.getAll();
    for (const label of labels) {
      const shortcut = commands.find(command => command.name === label.dataset.command)?.shortcut;
      label.textContent = shortcut || label.dataset.empty || '';
      label.hidden = !label.textContent;
    }
  } catch {
    for (const label of labels) {
      if (label.dataset.empty) label.textContent = '无法读取';
    }
    // Mouse controls work even when the browser cannot report its assignments.
  }
})();
