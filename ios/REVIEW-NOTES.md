# App Review Notes for JPEG XL

## No Account Required

JPEG XL converts photos, raw DNG images, animations, and panoramas to and from JPEG XL (`.jxl`) offline on iPhone and iPad. It requires no account, sign-in, subscription, purchase, or internet connection. Every feature and format works immediately on launch in Airplane Mode or while online, and every feature is free.

## First Launch

On first launch, JPEG XL opens directly to the **Library** workspace with no onboarding wall, sign-in screen, or permission prompt:

- **iPhone (compact width):** A single-column home screen with **Exact** and **Smaller** mode tiles, **Choose Photos** and **Open Files** buttons, a collapsed **Advanced** section, the top-right **Add** (`+`) and **More** (`...`) menus, and the bottom tab bar (**Library**, **Animated**, **Scene**, and **Glitch**).
- **iPad and wide screens:** The same adaptable tab bar or sidebar across **Library**, **Animated**, **Scene**, and **Glitch**, expanding once items are in **Library** into a two-column split view with the photo grid or list on the left and the full-resolution viewer on the right. Split View and Slide Over run in a single app scene.

## How to Try Each Feature

1. **Convert photos in Exact or Smaller mode:** On **Library**, choose **Smaller** (visual compression starting at **High**) or **Exact** (lossless conversion where standard JPEG files also restore byte-for-byte), or expand **Advanced** for **Quality** (**High**, **Very high**, or **Lossless**), **Effort**, **Size limit**, **Longer side**, **Remove location**, **Progressive**, **Convert new pictures to JPEG XL** (with **Include camera photos**), **Delete originals after a verified conversion**, **Keep screen awake**, and **JPEG XL album**. Tap **Choose Photos** or **Open Files** to pick images, ProRAW `.dng` files, or a folder, then tap **Convert** on the **Convert** sheet. Tap any finished photo to inspect the decoded `.jxl` with pinch-zoom, **Original** comparison, **Loupe** (4x pixel magnification), **Share**, **Save to Photos**, or **More** (`...`) for **Save to Files**, **Restore Original JPEG**, **Rename**, **Convert Again**, and **Remove**. From the library **More** menu, try **Show as List**, **Save All to Photos**, and **Save All as ZIP**.
2. **Crop, straighten, or convert `.jxl` back:** Tap the crop button on any still image tile in **Library** to crop or straighten before converting, or tap the edit button for **Image details**. Open an existing `.jxl` file through **Open Files** to view it and tap **Restore Original JPEG** (when lossless JPEG reconstruction data is present) or **Save PNG**.
3. **Animated:** Switch to the **Animated** tab and tap **Choose Photos** or **Open Files** to combine still images, an animated GIF, APNG, or WebP, or a video clip (trimmed in the built-in video trim sheet). Adjust **Reverse**, **Boomerang**, **Fade**, **Skip**, **Copy**, **Delete**, **Delay**, **Loops**, **Quality**, and **Advanced** (**Effort**, **Canvas**, **Fit**, **Align**, and **Scale**), then tap **Make JPEG XL** and save or **Share** the animated `.jxl`.
4. **Scene:** Switch to the **Scene** tab and tap **Choose Photos** or **Open Files** to stitch overlapping photos into a panorama or open an existing panorama, or tap **Capture Panorama** in the top-right toolbar on a device with a back camera to shoot guided overlapping frames. Explore the panorama in **Look Around** (drag, pinch-zoom, or device motion) or **Little Planet**, adjust **Advanced** (**Quality**, **Projection**, and **Longer side**), and tap **Save JPEG XL** to export with **Save to Photos**, **Save to Files**, or **Share**.
5. **Glitch:** Switch to the **Glitch** tab, tap **Choose Photos** or **Open Files**, and drag the two-band adjustment ring to break JPEG XL encoder stages live in pixel space, or tap **Surprise** for a random mix (with **Undo**, **Reset**, and **Clear**). Tap **Capture**, choose **Quality** and optional **Advanced** **Effort**, and export with **Save JXL**, **Save PNG**, **Save to Photos**, or **Share**.
6. **Share Extension:** In Photos or Files, tap **Share** on one or more images and choose **Convert to JPEG XL** to stage them into the shared App Group queue so they convert the next time you open **JPEG XL**.
7. **Shortcuts:** Open the Apple **Shortcuts** app and search for **JPEG XL** to run **Convert to JPEG XL** (opens **JPEG XL** to convert images offline), **Restore Original JPEG from JPEG XL** (opens **JPEG XL** to rebuild the exact original `.jpg`), or **Convert new pictures** (opens **JPEG XL** and runs an automatic conversion pass when **Convert new pictures to JPEG XL** is enabled in **Settings**).
8. **About, licenses, and feedback:** Tap **More** (`...`) on **Library** and choose **About JPEG XL** to see format details and tap **Licenses** to read all bundled open-source license texts, or tap **Report** beside **Feedback** at the foot of **Library** to open a prefilled report in Safari.

## Why Each Permission Is Asked

- **Photos Library Read and Write (`NSPhotoLibraryUsageDescription`):** **Choose Photos** uses Apple's out-of-process `PHPickerViewController` and asks for no permission. Full library access is requested only when you turn on **Convert new pictures to JPEG XL** (to detect newly saved pictures and verify `.jxl` copies), **JPEG XL album** (to file saved pictures into a **JPEG XL** album), or **Delete originals after a verified conversion** (where iOS always presents its own system confirmation sheet before removing originals).
- **Photos Add Only (`NSPhotoLibraryAddUsageDescription`):** Requested when you tap **Save to Photos** or **Save All to Photos** without prior library access so the app can add converted `.jxl` images to Photos without reading your library.
- **Camera (`NSCameraUsageDescription`):** Requested only when you tap **Capture Panorama** (or **New** and **Capture Panorama**) on the **Scene** tab on a device with a back camera to capture overlapping frames for a panorama.
- **Files and Folders (`NSDocumentsFolderUsageDescription`):** Used only for user-chosen files or folders opened via **Open Files** and files exported via **Save to Files**, **Save JXL**, **Save PNG**, or **Save All as ZIP**.

## Which Originals Can Be Deleted

An original is offered for deletion only after its JPEG XL file is read back from Photos and holds everything the original did. A photo changed in Photos after it was taken keeps its original, as does one added long after it was taken. iOS then asks, and nothing is removed without a yes. A Live Photo is offered only when the new picture is Live too, with the same movie byte for byte. Bursts, animations, Portrait photos with depth, and edited photos always keep their originals.

## Local Image Processing

All JPEG XL encoding, lossless JPEG recompression and restoration, ProRAW DNG tile compression, HDR gain-map preservation, animation encoding, panorama stitching, and glitch rendering happen locally on the iPhone or iPad. Images and metadata never leave the device unless exported or shared by the user, and the app contains no analytics, advertising, or tracking SDKs.
