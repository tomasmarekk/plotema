export function assetKind(mime: string) {
  if (mime === "text/plain" || mime === "application/pdf") return "document"
  return mime.startsWith("image/") ? "image" : "audio"
}

// Mirror core/src/assets.rs for local files and portable projects. Check
// the complete document, including bad UTF-8 beyond the initial header.
export function validDocument(mime: string, bytes: Uint8Array) {
  if (mime === "text/plain" && bytes.length > 0) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
      return !/^\uFEFF*%PDF-/.test(text) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
    } catch {
      return false
    }
  }
  if (mime !== "application/pdf" || !/^%PDF-[12]\.\d/.test(String.fromCharCode(...bytes.subarray(0, 8))))
    return false
  let end = bytes.length
  while (end && [9, 10, 12, 13, 32].includes(bytes[end - 1])) end--
  return String.fromCharCode(...bytes.subarray(Math.max(0, end - 5), end)) === "%%EOF"
}
