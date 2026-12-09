const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { buildPkg } = require('./pkg.js');

const app = express();
const upload = multer({ dest: path.join(require('os').tmpdir(), 'itp-web-') });

app.use(express.static('public'));
app.use(express.urlencoded({ extended: true }));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.post('/convert', upload.fields([
  { name: 'image', maxCount: 1 },
  { name: 'icon', maxCount: 1 },
  { name: 'bg', maxCount: 1 },
]), (req, res) => {
  try {
    if (!req.files || !req.files.image) {
      return res.status(400).send('No image uploaded.');
    }
    const title = req.body.title || 'Image App';
    const outName = (req.body.outName || path.basename(req.files.image[0].originalname, path.extname(req.files.image[0].originalname)) + '.pkg');
    const outPath = path.join(require('os').tmpdir(), outName);

    const result = buildPkg({
      title,
      iconPath: req.files.icon ? req.files.icon[0].path : null,
      bgPath: req.files.bg ? req.files.bg[0].path : null,
      imagePath: req.files.image[0].path,
      outPath,
    });

    res.download(result.outPath, path.basename(result.outPath), (err) => {
      try { fs.unlinkSync(req.files.image[0].path); } catch (e) {}
      if (req.files.icon) try { fs.unlinkSync(req.files.icon[0].path); } catch (e) {}
      if (req.files.bg) try { fs.unlinkSync(req.files.bg[0].path); } catch (e) {}
      try { fs.unlinkSync(result.outPath); } catch (e) {}
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Conversion failed: ' + err.message);
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Image-To-PKG web server running at http://localhost:${PORT}`));
