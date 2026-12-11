# Client 3D viewer

A web viewer for Rhino models, for sharing with clients. It has a clay-studio look with ambient occlusion, soft shadows, gentle reflections, edge lines and light/dark modes.

## Pages
- `index.html`: the viewer. Open a .3dm or .glb file from your computer, or load one from a link.
- `builder.html`: paste a Dropbox share link and get a client link.

## Client links
`index.html?m=<model link>&t=<project name>&c=<subtitle>&theme=dark`

Dropbox share links are converted to direct downloads automatically. To update a model, replace the file in Dropbox and keep the same name: the client's link keeps working.

## Branding
Edit `js/config.js` to set the studio name, logo and default theme.

## Rhino tips
- Colours come from each object's display colour (by layer or by object).
- Curved surfaces need render meshes: save from a shaded view and don't use "Save Small", or export .glb.
- Layers named with "glass" or "glazing" are shown see-through.
- Curves, points and text dots are hidden.

## Hosting
The site is static: GitHub Pages serves it as is (Settings › Pages › deploy from the main branch). No build step is needed. three.js and rhino3dm are included in `vendor/`.
