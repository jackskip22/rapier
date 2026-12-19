// SPDX-License-Identifier: MIT
import {positionNativeDiagram, presentNativeFlowchart, createRenderer as createCoreRenderer} from './render-core.mjs';
import {__rapierCreateHtmlExportRenderer} from './render-html-export.mjs';
import {__rapierCreateDocxStyleRenderer} from './render-docx.mjs';
export function createRenderer(runtime) {
  return createCoreRenderer({...runtime, htmlExportFactory: __rapierCreateHtmlExportRenderer, docxStyleFactory: __rapierCreateDocxStyleRenderer});
}
export {positionNativeDiagram, presentNativeFlowchart};
