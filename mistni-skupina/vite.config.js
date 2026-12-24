/** Ship one self-contained HTML file: scripts and styles go inline. */
const inline = {
  name: "inline",
  enforce: "post",
  generateBundle(_, bundle) {
    const html = bundle["index.html"];
    for (const [file, item] of Object.entries(bundle)) {
      if (item === html) continue;
      const js = item.type === "chunk";
      const tag = new RegExp(`<(script|link)[^>]*${file.replaceAll(".", "\\.")}[^>]*>(</script>)?`);
      const body = js ? item.code.replaceAll("</script", "<\\/script") : item.source;
      html.source = html.source.replace(tag, "");
      html.source = js
        ? html.source.replace("</body>", () => `<script type="module">${body}</script>\n</body>`)
        : html.source.replace("</head>", () => `<style>${body}</style>\n</head>`);
      delete bundle[file];
    }
  },
};
export default { base: "./", plugins: [inline], build: { target: "es2022", modulePreload: false } };
