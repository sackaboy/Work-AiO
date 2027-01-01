import type { NewContent } from "../api";
import type { NewItem } from "./api";

/** What is created in a folder. */
export interface NewEntry {
  name: string;
  folder: boolean;
  more?: NewContent;
}

const NAME = "${name}";
const PACKAGE = "${package}";
/** Where folders are packages, such as `src/main/java`. The list of files joins their names in the same places. */
const SOURCES = /^(?:.*?\/)?src\/[^/]+\/(?:java|kotlin|scala|groovy)(?=\/|$)/;
const IDENTIFIER = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
/** A line that names the package, and an empty one after it. */
const PACKAGE_LINES = /^.*\$\{package\}.*(?:\n|$)\n?/gm;

/** `com.example`, empty at the top of the packages, or null where folders are only folders. */
function packageOf(folder: string): string | null {
  const top = SOURCES.exec(folder)?.[0];
  return top === undefined ? null : folder.slice(top.length + 1).replaceAll("/", ".");
}

/** Whether the user has to enter a name. */
export const asksName = ({ file }: NewItem): boolean => file == null || file.includes(NAME);

/** A file such as `package-info.java` is only about its package. */
export const fits = (item: NewItem, folder: string): boolean =>
  asksName(item) || !item.text.includes(PACKAGE) || !!packageOf(folder);

/** Fills in what a plugin declares. Throws when `typed` cannot be a name. */
export function newEntry(item: NewItem, folder: string, typed: string): NewEntry {
  const { file, text, packages } = item;
  const top = packageOf(folder);
  // The ending is often typed too.
  const ending = file?.startsWith(NAME) ? file.slice(NAME.length) : "";
  const wanted = ending && typed.endsWith(ending) ? typed.slice(0, -ending.length) : typed;
  const above = packages && top !== null ? wanted.split(".") : [wanted];
  if (packages && file != null && !above.every((part) => IDENTIFIER.test(part))) throw new Error(`“${typed}” is not a valid name`);
  const name = above.pop()!;
  if (file == null) return { name, folder: true, more: { above, text: "" } };
  const inPackage = [top, ...above].filter(Boolean).join(".");
  // Functions, as a name can have `$` in it.
  const filled = (inPackage ? text.replaceAll(PACKAGE, () => inPackage) : text.replace(PACKAGE_LINES, "")).replaceAll(NAME, () => name);
  return { name: file.replaceAll(NAME, () => name), folder: false, more: { above, text: filled } };
}
