# App Review Notes for Watercolor

## First Launch

Watercolor opens straight onto a blank sheet of cold-press watercolor paper, ready to paint right away with a finger, Apple Pencil, mouse, or trackpad. Launch shows no onboarding wall, sign-in screen, or permission prompt. System permission dialogs appear only when you choose an action that uses them, such as importing a picture from Photos, taking a reference photo with Camera, or saving an image to Photos from the Share sheet.

## Trying Every Feature Without an Account

Watercolor has no accounts, sign-in, or registration. Every feature carried in this release is available free from first launch.

1. **Paint, draw, and blend on paper**: Drag across the canvas with one finger or Apple Pencil to lay down wet watercolor pigment. Use two fingers to pan and pinch-zoom. Tap **Watercolor** at the top left to switch between Watercolor, Brushes, Pen, Shape, Text, Select, Eraser, Image, and Effects, or tap **Layers** at the top right to manage layers. Apple Pencil pressure, tilt, hover preview on supported iPad models, double-tap, barrel roll, and Apple Pencil Pro squeeze work automatically on compatible hardware.
2. **Brushes, colors, size, and water**: A floating bar sits at the bottom of the paper. Tap the brush button to choose Round, Rigger, Dry Brush, or other carried brushes, or open the brush angle dial. Tap the color dot to choose from the carried pigments. Drag the size pill sideways for brush size and up or down for water, or tap it for water presets, exact sliders, and Advanced wash controls. Grayed brushes and colors are omitted from this app and show the notice "Rapier exclusive" with no link or purchase option when tapped.
3. **Undo, Set, mixing, Clear, and Feedback**: Undo, Redo, and Set are on the bar. On iPad, the wells button on the bar opens six mixing wells where you can drop a color from the swatches to mix and tap a mix to paint with it. The More button (`...`) at the end of the bar holds Clear at the top, Feedback next, and paper and paint options below (including Mixing Wells on iPhone).
4. **Open, save, export, time-lapse, and share**: Tap the painting menu at the top right to start a new painting, open an existing `.svg`, `.jxl`, `.ora`, `.html`, or raster image from Files, save in place, save a copy, make a time-lapse video, print, or open the native Share sheet to AirDrop, share, or save the finished painting to Photos.
5. **Hardware keyboard, multi-window, and Shortcuts**: On iPad with a hardware keyboard, standard Command shortcuts (`Cmd+Z`, `Cmd+Shift+Z`, `Cmd+S`, `Cmd+Shift+S`, `Cmd+O`, `Cmd+N`, `Cmd+P`) and Stage Manager or Split View multiple windows work out of the box. Siri and the Shortcuts app also expose actions such as Choose Color, Choose Brush, Choose Paper, Undo, Save Painting, and Share Painting.

## Everything Runs Locally

All watercolor fluid simulation, pigment mixing, WebGPU and Canvas 2D rendering, document recovery, and file saving run locally on your iPhone or iPad. Watercolor serves its bundled interface from an in-process `127.0.0.1` loopback listener verified by SHA-256 digests and makes zero automatic external network requests. The app includes no analytics, no advertising or tracking SDKs, and no remote accounts. Works identically in Airplane Mode.
