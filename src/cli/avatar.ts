import { h } from "../dom";
import type { Person } from "./api";

/**
 * Edge of the pictures that are asked for. GitHub answers with the same larger
 * pattern for every address it does not know.
 */
const SIZE = 64;

/** Whether an address has a picture, so that drawing again neither flickers nor asks again. */
const known = new Map<string, boolean>();

/** Picture of a person, or the first letters of the name while there is none. */
export function avatar(person: Person): HTMLElement {
  const address = person.avatar;
  const element = h("span", {
    class: "avatar",
    testid: "avatar",
    "aria-hidden": "true",
    title: person.name,
    style: `background: hsl(${hue(person.name)} 45% 38%)`,
    text: initials(person.name),
  });
  if (!address || known.get(address) === false) return element;
  const image = h("img", {
    alt: "",
    hidden: !known.has(address),
    referrerpolicy: "no-referrer",
    src: address,
    on: {
      load: () => {
        const real = image.naturalWidth <= SIZE;
        known.set(address, real);
        if (real) image.hidden = false;
        else image.remove();
      },
      // Not remembered: the network may be back the next time.
      error: () => image.remove(),
    },
  });
  element.append(image);
  return element;
}

function initials(name: string): string {
  const words = name.split(/\s+/).filter((word) => /^\p{L}/u.test(word));
  const letters = [words[0], words.length > 1 ? words[words.length - 1] : undefined];
  return letters.map((word) => (word ? Array.from(word)[0].toUpperCase() : "")).join("") || "?";
}

/** The same colour for the same name, every time. */
function hue(name: string): number {
  return Array.from(name).reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) % 360, 0);
}
