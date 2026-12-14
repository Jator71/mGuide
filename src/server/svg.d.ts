// SVG files are imported as text (`with { type: "text" }`) and inlined into the server build.
declare module "*.svg" {
    const content: string;
    export default content;
}
