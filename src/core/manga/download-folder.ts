/**
 * Manhwa downloads on the phone's disk, for the core (downloads.ts): the gallery downloads folder
 * (Library/Application Support/GalleryDownloads, GalleryDownloads.swift: excluded from backup, never Photos or Files),
 * one mg-<hash> sub-folder per chapter, and the two JSON slots of the queue and the settings. The native downloader
 * writes the same folders; the page loads their files through Capacitor's file URL like gallery photos.
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { NativeFs } from '../native-api.ts';
import type { JsonSlot, MangaDownloadFolder } from './downloads.ts';

const plainId = (id: string): boolean => /^[A-Za-z0-9_-]{1,100}$/.test(id);
const plainName = (name: string): boolean => /^[A-Za-z0-9._-]{1,120}$/.test(name) && !name.includes('..');

/** The downloads folder under the device-only base folder (the same path GalleryDownloadStore.root() uses). */
export function galleryFolder(fs: NativeFs, localRoot: string): MangaDownloadFolder {
  const root = `${localRoot.replace(/\/+$/, '')}/GalleryDownloads`;
  const at = (id: string, name?: string): string => {
    if (!plainId(id) || (name !== undefined && !plainName(name))) throw new Error('Not a download file name');
    return name === undefined ? `${root}/${id}` : `${root}/${id}/${name}`;
  };
  return {
    ids: () => {
      try {
        return fs.isDirectory(root) ? fs.list(root) : [];
      } catch {
        return [];
      }
    },
    size: (id, name) => {
      const p = at(id, name);
      return fs.exists(p) ? fs.size(p) : 0;
    },
    read: (id, name) => fs.readText(at(id, name)) ?? null,
    readBase64: (id, name) => fs.readBase64(at(id, name)) ?? null,
    write: (id, name, data, base64) => {
      const dir = at(id);
      const dest = at(id, name);
      // ".part" names are what the native downloader treats as unfinished leftovers (never read as a saved file).
      const tmp = `${dest}.part`;
      if (!fs.isDirectory(dir)) fs.mkdirp(dir);
      if (base64) fs.writeBase64(tmp, data);
      else fs.writeText(tmp, data);
      if (fs.exists(dest)) fs.remove(dest);
      fs.move(tmp, dest);
    },
    remove: (id) => {
      const dir = at(id);
      if (fs.exists(dir)) fs.remove(dir);
    },
  };
}

/** One JSON file of a store (folders made on write). */
export function storeSlot(store: FileStore, path: string): JsonSlot {
  return {
    read: () => store.readText(path),
    write: async (text) => {
      const dir = path.slice(0, path.lastIndexOf('/'));
      if (dir) store.mkdirp(dir);
      await store.writeText(path, text);
    },
  };
}
