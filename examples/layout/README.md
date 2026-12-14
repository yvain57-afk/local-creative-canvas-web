# Offline poster layout · 离线排版演示

[Download HTML · 下载单页](https://github.com/yvain57-afk/local-creative-canvas-web/releases/download/layout-demo-v1/Canvas-Layout.html)

Open the downloaded page locally. Insert a note, add another poster and finish the layout. Switch languages without losing your arrangement. The artwork is drawn with inline SVG. The demo uses the same placement function as the web canvas, without account access, model calls or persistent storage.

在浏览器打开下载的网页。插入便签，再放入一张海报。试着在第二组插入便签，观察哪一行会让出空位。「从头开始」可清空本次演示。直接打开模板不会加载排版函数，请使用上方下载的单页，或按下方命令构建。

![Layout with an inserted note](preview.svg)

## Build and test · 从仓库根目录构建和测试

Node.js 22, no package installation required.

```sh
node examples/layout/build.mjs Canvas-Layout.html
node --test test/offline-layout.test.mjs
```

The build inserts [the placement function](../../mcp/lib/web-image-layout.mjs), [the license](../../LICENSE) and [the credits](../../NOTICE.md) into a self-contained page. The tests exercise the generated script with simulated controls. To check the UI, open the generated file, switch languages and verify that each poster stays in its own series.
