// Apply the saved theme before first paint to avoid a flash of the
// default light theme for dark-mode users. External file (not inline)
// so the strict Content-Security-Policy script-src 'self' allows it.
try {
  var d = document.documentElement
  var t = localStorage.getItem('quiet-notes.theme')
  var m = localStorage.getItem('quiet-notes.mode')
  if (t) d.dataset.theme = t
  if (m) d.dataset.mode = m
  if (m === 'dark') document.querySelector('meta[name="theme-color"]').setAttribute('content', '#1c1a18')
} catch (e) { /* storage unavailable */ }
