// Characters not allowed in file names on common platforms, plus control chars
// eslint-disable-next-line no-control-regex
const INVALID_CHARS = /[<>:"|?*\u0000-\u001f]/g;

/**
 * "photo.jpg", 2 -> "photo (2).jpg". Keeps dotfiles and extensionless names sane.
 */
export function numberedName(name: string, n: number): string {
  if (n <= 0) return name;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${name} (${n})`;
  return `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
}

/** Last path segment, with characters that are invalid in file names removed. */
export function safeFileName(path: string): string {
  const last = path.split(/[\\/]/).pop() || "";
  const cleaned = last.replace(INVALID_CHARS, "_").trim();
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "file";
}

/** Path segments safe to use as directory names (drops "", ".", ".."). */
export function safeDirSegments(path: string): string[] {
  const parts = path.split(/[\\/]/);
  parts.pop();
  return parts
    .map((p) => p.replace(INVALID_CHARS, "_").trim())
    .filter((p) => p && p !== "." && p !== "..");
}

/**
 * Creates a file in `dir` without overwriting an existing one:
 * "a.txt", then "a (1).txt", "a (2).txt", ...
 */
export async function createUniqueFile(
  dir: FileSystemDirectoryHandle,
  name: string
): Promise<FileSystemFileHandle> {
  for (let n = 0; n < 1000; n++) {
    const candidate = numberedName(name, n);
    try {
      await dir.getFileHandle(candidate); // exists -> try the next number
    } catch (err) {
      if ((err as DOMException)?.name === "NotFoundError") {
        return dir.getFileHandle(candidate, { create: true });
      }
      throw err;
    }
  }
  throw new Error(`Too many files named ${name}`);
}
