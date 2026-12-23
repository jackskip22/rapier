// SPDX-License-Identifier: AGPL-3.0-only

export function openaiToolMeta({name, editor = false, uiResource}) {
  const hostedOpen = name === 'open' && !editor && Boolean(uiResource);
  const hostedConvert = name === 'convert' && !editor;
  return {
    lead: editor ? {'openai/widgetAccessible': true} : {},
    tail: {
      ...(hostedOpen ? {'openai/ui': {entrypoints: [{type: 'global'}, {type: 'thread'}, {type: 'file', extensions: ['.md', '.svg', '.jxl']}]}} : {}),
      ...(name === 'open' && uiResource ? {'openai/toolInvocation/invoking': 'Opening Rapier', 'openai/toolInvocation/invoked': 'Document opened'} : {}),
      ...(hostedConvert ? {'openai/fileParams': ['files']} : hostedOpen ? {'openai/fileParams': ['chat_file']} : {}),
      ...(hostedConvert && uiResource ? {'openai/toolInvocation/invoking': 'Opening converter', 'openai/toolInvocation/invoked': 'Converter ready'} : {}),
    },
  };
}

export function openaiResourceMeta({domain, connectDomains, resourceDomains}) {
  return {
    'openai/widgetDomain': domain,
    'openai/ui': {availableDisplayModes: ['inline', 'fullscreen']},
    'openai/widgetCSP': {connect_domains: connectDomains, resource_domains: resourceDomains},
    'openai/widgetDescription': 'Rapier is the shared editor for this document. Edit its text and drawings, review attributed changes, and export an independent Markdown file or offline editor.',
  };
}
