import google from "./google-java-style.xml?raw";

/** How the lines of a language go in. */
export interface Indents {
  size: number;
  /** For a line that goes on with the one before. Only for reformatting. */
  continuation: number;
  tabWidth: number;
  tabs: boolean;
}

export interface CodeLanguage {
  /** As IntelliJ calls it. */
  id: string;
  label: string;
  files: RegExp;
  /** Of IntelliJ, for what a style does not say. */
  usual: Indents;
}

const indents = (size: number, continuation: number, tabWidth: number, tabs = false): Indents => ({ size, continuation, tabWidth, tabs });

export const LANGUAGES: CodeLanguage[] = [
  { id: "JAVA", label: "Java", files: /\.java$/i, usual: indents(4, 8, 4) },
  { id: "kotlin", label: "Kotlin", files: /\.kts?$/i, usual: indents(4, 8, 4) },
  { id: "JavaScript", label: "JavaScript", files: /\.[cm]?jsx?$/i, usual: indents(4, 4, 4) },
  { id: "TypeScript", label: "TypeScript", files: /\.[cm]?tsx?$/i, usual: indents(4, 4, 4) },
  { id: "JSON", label: "JSON", files: /\.json$/i, usual: indents(2, 8, 4) },
  { id: "HTML", label: "HTML", files: /\.html?$/i, usual: indents(4, 8, 4) },
  { id: "XML", label: "XML", files: /\.(xml|xsd|xsl)$/i, usual: indents(4, 8, 4) },
  { id: "CSS", label: "CSS", files: /\.css$/i, usual: indents(4, 8, 4) },
  { id: "yaml", label: "YAML", files: /\.ya?ml$/i, usual: indents(2, 2, 4) },
  { id: "Python", label: "Python", files: /\.py$/i, usual: indents(4, 8, 4) },
  { id: "SQL", label: "SQL", files: /\.sql$/i, usual: indents(4, 8, 4) },
  { id: "go", label: "Go", files: /\.go$/i, usual: indents(4, 8, 4, true) },
];

/** The style that is there from the start. */
export const GOOGLE = "Google Style";
const KEY = "carson-cli.code-style";
const MAX_LENGTH = 1_000_000;

interface Kept {
  chosen: string;
  /** While typing, a file and its project go before the style. */
  follow: boolean;
  /** The XML of the styles that were imported or changed, by their name. */
  styles: Record<string, string>;
}

function kept(): Kept {
  const found = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Kept>;
  return { chosen: GOOGLE, follow: true, styles: {}, ...found };
}

const keep = (change: Partial<Kept>): void => localStorage.setItem(KEY, JSON.stringify({ ...kept(), ...change }));

export const chosenStyle = (): string => kept().chosen;
export const styleNames = (): string[] => [GOOGLE, ...Object.keys(kept().styles).filter((name) => name !== GOOGLE)];
export const chooseStyle = (name: string): void => keep({ chosen: name });
export const followsFiles = (): boolean => kept().follow;
export const setFollowsFiles = (follow: boolean): void => keep({ follow });
/** The chosen style, as IntelliJ reads it. */
export const styleXml = (): string => kept().styles[chosenStyle()] ?? google;
/** Whether there is something to take back. Without it an imported style is gone. */
export const isKept = (name: string): boolean => name in kept().styles;

/** Takes an imported style away, or the changes to the one that came with the app. */
export function dropStyle(name: string): void {
  const { [name]: _dropped, ...styles } = kept().styles;
  keep({ styles, chosen: GOOGLE });
}

function read(xml: string): Element {
  const root = new DOMParser().parseFromString(xml, "text/xml").documentElement;
  if (root.nodeName === "parsererror" || root.querySelector("parsererror")) throw "This is not an XML file.";
  // In `.idea/codeStyles/Project.xml` it is inside of something else.
  const scheme = root.nodeName === "code_scheme" ? root : root.querySelector("code_scheme");
  if (!scheme) throw "This is not a code style of IntelliJ. In IntelliJ export it as “IntelliJ IDEA code style XML”.";
  return scheme;
}

/** What was read last. Every file that is opened asks for it. */
let last: { xml: string; scheme: Element } | null = null;

/** The chosen style, only to look at. */
function chosenScheme(): Element {
  const xml = styleXml();
  if (last?.xml !== xml) last = { xml, scheme: read(xml) };
  return last.scheme;
}

/** Adds the style in a file to the others, and chooses it. */
export function importStyle(xml: string): string {
  if (xml.length > MAX_LENGTH) throw "This file is too large for a code style.";
  const scheme = read(xml);
  const wanted = scheme.getAttribute("name")?.trim() || "Imported";
  const taken = styleNames();
  let name = wanted;
  for (let number = 2; taken.includes(name); number += 1) name = `${wanted} (${number})`;
  keep({ chosen: name, styles: { ...kept().styles, [name]: new XMLSerializer().serializeToString(scheme) } });
  return name;
}

const childOf = (parent: Element, tag: string, name?: [string, string]): Element | undefined =>
  Array.from(parent.children).find((child) => child.nodeName === tag && (!name || child.getAttribute(name[0]) === name[1]));

function childIn(parent: Element, tag: string, name?: [string, string]): Element {
  const found = childOf(parent, tag, name);
  if (found) return found;
  const child = parent.ownerDocument.createElement(tag);
  if (name) child.setAttribute(...name);
  return parent.appendChild(child);
}

const OPTIONS: Array<[keyof Indents, string]> = [
  ["size", "INDENT_SIZE"],
  ["continuation", "CONTINUATION_INDENT_SIZE"],
  ["tabWidth", "TAB_SIZE"],
  ["tabs", "USE_TAB_CHARACTER"],
];

function indentsIn(scheme: Element, { id, usual }: CodeLanguage): Indents {
  const settings = childOf(scheme, "codeStyleSettings", ["language", id]);
  const options = settings && childOf(settings, "indentOptions");
  const found: Indents = { ...usual };
  for (const [key, name] of OPTIONS) {
    const value = options && childOf(options, "option", ["name", name])?.getAttribute("value");
    if (key === "tabs") found.tabs = value ? value === "true" : usual.tabs;
    else found[key] = Number(value) || usual[key];
  }
  return found;
}

/** What the chosen style says for each language. */
export function styleIndents(): Array<{ language: CodeLanguage; indents: Indents }> {
  const scheme = chosenScheme();
  return LANGUAGES.map((language) => ({ language, indents: indentsIn(scheme, language) }));
}

/** What the chosen style says for a file, or null when it is of another language. */
export function indentsFor(path: string): Indents | null {
  const language = LANGUAGES.find(({ files }) => files.test(path));
  return language ? indentsIn(chosenScheme(), language) : null;
}

/** Changes the chosen style. All else in it stays. */
export function setIndents(language: string, changed: Indents): void {
  const scheme = read(styleXml());
  const options = childIn(childIn(scheme, "codeStyleSettings", ["language", language]), "indentOptions");
  for (const [key, name] of OPTIONS) childIn(options, "option", ["name", name]).setAttribute("value", String(changed[key]));
  keep({ styles: { ...kept().styles, [chosenStyle()]: new XMLSerializer().serializeToString(scheme) } });
}

/** A style can say that `.editorconfig` files do not count. */
export function usesEditorConfig(): boolean {
  const settings = childOf(chosenScheme(), "editorconfig");
  return !settings || childOf(settings, "option", ["name", "ENABLED"])?.getAttribute("value") !== "false";
}
