/** For a dialog: a click on a message doesn't close it. */
export const notForToasts = (e: CustomEvent<{ originalEvent: Event }>) => {
  if ((e.detail.originalEvent.target as Element | null)?.closest("[data-sonner-toaster]")) e.preventDefault()
}
