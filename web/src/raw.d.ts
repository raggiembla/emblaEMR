// Vite's ?raw import: the file's text as a string (used for the Demo steps dialog).
declare module '*.md?raw' {
  const text: string;
  export default text;
}
