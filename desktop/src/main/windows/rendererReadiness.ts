/** Whether a navigation replaces the page that completed the init handshake. Subframe loads (artifact and web previews) and same-document navigations keep the page, and with it the handshake, so they must not hold back host calls. */
export function navigationReplacesPage(details: { isMainFrame: boolean; isSameDocument: boolean }): boolean {
  return details.isMainFrame && !details.isSameDocument;
}
