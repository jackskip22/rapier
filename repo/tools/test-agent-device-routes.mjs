// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {editorRequest, validPreference, PREFERENCE_SCHEMAS} from '../agent/editor.mjs';
import {TOOLS} from '../agent/catalog.mjs';

const state = () => ({documentId: 'preference-routes', revision: 0, text: '# Exact source\n'});

test('focus, typewriter and audioSpeed are in the show tool and accept their values', () => {
  const listed = TOOLS.find(tool => tool.name === 'show').inputSchema.properties.preference.enum;
  for (const [name, values] of [['focus', [true, false]], ['typewriter', [true, false]], ['audioSpeed', ['0.75', '1', '1.25', '1.5', '2']]]) {
    assert.ok(listed.includes(name), name + ' is listed');
    assert.ok(Object.hasOwn(PREFERENCE_SCHEMAS, name), name + ' has a schema');
    for (const value of values) {
      assert.equal(validPreference(name, value), true, name + ' ' + value);
      const sent = editorRequest(state(), 'editor.set_preferences', {preference: name, value});
      assert.notEqual(sent.outcome, 'refused', name + ' ' + value + ' reaches the editor');
    }
  }
  assert.equal(validPreference('audioSpeed', '3'), false);
  assert.equal(validPreference('focus', 'yes'), false);
});

test('readOnly, assets and notesSkills stay the person\'s', () => {
  const listed = TOOLS.find(tool => tool.name === 'show').inputSchema.properties.preference.enum;
  for (const name of ['readOnly', 'assets', 'notesSkills']) assert.ok(!listed.includes(name), name);
});

import {editorNeedsTap, EDITOR_ACTIONS, EDITOR_TOOL_ACTIONS} from '../agent/editor.mjs';

test('show asks for a recording or an attachment: a device action that needs the person\'s tap', () => {
  const target = TOOLS.find(tool => tool.name === 'show').inputSchema.properties.target.enum;
  for (const [name, action] of [['record', 'record_audio'], ['attachment', 'add_attachment']]) {
    assert.ok(target.includes(name), name + ' is a show target');
    assert.ok(EDITOR_ACTIONS.includes(action), action);
    const sent = editorRequest(state(), 'document.device_action', {action});
    assert.equal(sent.outcome, 'ok');
    assert.equal(sent.request.action, action);
    assert.equal(editorNeedsTap(sent.request), true, action + ' waits for a tap');
    assert.equal(editorRequest(state(), 'document.device_action', {action, text: 'x'}).outcome, 'refused', action + ' takes no passage');
  }
  assert.deepEqual([EDITOR_TOOL_ACTIONS['editor.record_audio'], EDITOR_TOOL_ACTIONS['editor.add_attachment']], ['record_audio', 'add_attachment']);
});
