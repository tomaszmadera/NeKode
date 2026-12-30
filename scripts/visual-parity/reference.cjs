const { app, BrowserWindow } = require('electron')

app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({
      width: 1280,
      height: 800,
      useContentSize: true,
      frame: false,
      webPreferences: { sandbox: true },
    })
    await window.loadFile(process.env.NEKODE_VISUAL_REFERENCE_HTML)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
app.on('window-all-closed', () => app.quit())
