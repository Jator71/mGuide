// Bun inlines the file as a string with the "text" import attribute; its
// typings describe .html imports as HTML bundles, hence the cast.
import page from "./admin.html" with { type: "text" };

/** The admin page, bundled into the server build as a string. */
export const adminPage = page as unknown as string;

import guide from "./guide.html" with { type: "text" };

/** The TV-grid view of a generated guide file. */
export const guidePage = guide as unknown as string;

import favicon from "./favicon.svg" with { type: "text" };

/** The mGuide app icon (navy background): the browser tab icon and the logo in the page headers. */
export const faviconSvg = favicon;
