import type { BookmarkTree, Folder } from "./types";

export function childFolders(tree: BookmarkTree, parentId: number | null): Folder[] {
  return tree.folders.filter((folder) => folder.parent_id === parentId);
}

/** The folder itself plus every folder nested under it. */
export function subtreeIds(tree: BookmarkTree, id: number): Set<number> {
  const ids = new Set<number>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of tree.folders) {
      if (folder.parent_id !== null && ids.has(folder.parent_id) && !ids.has(folder.id)) {
        ids.add(folder.id);
        grew = true;
      }
    }
  }
  return ids;
}

export function folderName(tree: BookmarkTree, id: number | null): string {
  if (id === null) return "Unfiled bookmarks";
  return tree.folders.find((folder) => folder.id === id)?.name ?? "Folder";
}
