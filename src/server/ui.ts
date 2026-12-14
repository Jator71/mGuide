// Bun inlines the file as a string with the "text" import attribute; its
// typings describe .html imports as HTML bundles, hence the cast.
import page from "./admin.html" with { type: "text" };

/** The admin page, bundled into the server build as a string. */
export const adminPage = page as unknown as string;
