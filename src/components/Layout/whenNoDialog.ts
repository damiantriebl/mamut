const OPEN_DIALOG = ["dialog", "alertdialog"]
  .map((role) => `[role="${role}"]:not([data-state="closed"])`)
  .join(",");

/** Los atajos no actúan sobre lo que quedó detrás de un diálogo. */
export const whenNoDialog = (action: () => void) => () => {
  if (!document.querySelector(OPEN_DIALOG)) action();
};
