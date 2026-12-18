export async function saveFile(bytes: Uint8Array, filename: string) {
  if (window.desktopRuntime) return window.desktopRuntime.saveExport(filename, bytes)
  return downloadFile(filename, bytes)
}

export async function downloadFile(filename: string, bytes: Uint8Array) {
  const link = document.createElement('a')
  link.download = filename
  link.href = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], {
    type: filename.endsWith('.html') ? 'text/html;charset=utf-8'
      : filename.endsWith('.csv') ? 'text/csv;charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  return true
}
