// Corre solo en la página local de VideoDL: lee el token y se lo pasa a la extensión.
const meta = document.querySelector('meta[name="videodl-token"]');
if (meta && meta.content) {
  chrome.runtime.sendMessage({ type: "pair", token: meta.content });
}
