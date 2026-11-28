import { describe, expect, it } from "vitest";
import {
  createUniqueFile,
  numberedName,
  safeDirSegments,
  safeFileName,
} from "@/utils/fileNames";

describe("file name helpers", () => {
  it("numbers names before the extension", () => {
    expect(numberedName("photo.jpg", 0)).toBe("photo.jpg");
    expect(numberedName("photo.jpg", 2)).toBe("photo (2).jpg");
    expect(numberedName("README", 1)).toBe("README (1)");
    expect(numberedName(".env", 1)).toBe(".env (1)");
  });

  it("keeps only a safe last segment", () => {
    expect(safeFileName("folder/sub/a.txt")).toBe("a.txt");
    expect(safeFileName("..\\..\\evil.exe")).toBe("evil.exe");
    expect(safeFileName("..")).toBe("file");
    expect(safeFileName('we<ird>:"name?.txt')).toBe("we_ird___name_.txt");
  });

  it("drops traversal segments from folder paths", () => {
    expect(safeDirSegments("../a/./b/c.txt")).toEqual(["a", "b"]);
    expect(safeDirSegments("c.txt")).toEqual([]);
  });

  it("never overwrites an existing file", async () => {
    const existing = new Set(["a.txt", "a (1).txt"]);
    const created: string[] = [];
    const dir = {
      async getFileHandle(name: string, opts?: { create?: boolean }) {
        if (opts?.create) {
          created.push(name);
          return { name } as unknown as FileSystemFileHandle;
        }
        if (existing.has(name)) return { name } as unknown as FileSystemFileHandle;
        throw new DOMException("missing", "NotFoundError");
      },
    } as unknown as FileSystemDirectoryHandle;

    const handle = await createUniqueFile(dir, "a.txt");
    expect(handle.name).toBe("a (2).txt");
    expect(created).toEqual(["a (2).txt"]);
  });
});
