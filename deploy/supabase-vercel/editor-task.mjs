import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Document and block IDs in the deployed wiki. No people data is bundled.
const wiki = {
  workspaceId: 'bae718ce-f120-4e47-b2e9-af4a55eec811',
  boardDocId: 'NqbAZFT5Yvdjlb7MPBklu',
  boardBlockId: 'aV6WS5U9sY',
  assigneeColumnId: 'tlOkIfiXCB',
  dueDateColumnId: 'xrAwERQsE-',
  peopleDocId: 'b9nWm9uWa0',
  peopleBlockId: 'tkRTtGMxZe',
};

// This function runs inside the published browser bundles. A task card is a
// native reference to a row in To-dos, so both editors write the same Yjs data.
function createTaskEditor(wiki) {
  const subscriptions = new WeakMap();
  const help = 'Open Tasks from the collection and try again.';

  function insertionAnchor(model) {
    const { store } = model;
    let anchor = model;
    let parent = store.getParent(anchor);
    while (parent && ['affine:list', 'affine:paragraph', 'affine:callout'].includes(parent.flavour)) {
      anchor = parent;
      parent = store.getParent(anchor);
    }
    return parent?.flavour === 'affine:note' ? anchor : null;
  }

  function canInsert({ model }) {
    const { store } = model;
    return Boolean(
      store.workspace.id === wiki.workspaceId &&
      store.id !== wiki.boardDocId &&
      !store.readonly &&
      model.text &&
      insertionAnchor(model)
    );
  }

  function getStore(workspace, id) {
    if (workspace.meta.getDocMeta(id)?.trash) return;
    return workspace.getDoc(id)?.getStore({ id: 'affine-task-editor' });
  }

  function database(store, id) {
    const model = store?.getBlock(id)?.model;
    return model?.flavour === 'affine:database' ? model : null;
  }

  function taskColumns(board) {
    const columns = board?.props.columns ?? [];
    return {
      assignee: columns.find(column => column.id === wiki.assigneeColumnId && column.type === 'rich-text'),
      dueDate: columns.find(column => column.id === wiki.dueDateColumnId && column.type === 'date'),
    };
  }

  async function loadBoard(store) {
    const boardStore = getStore(store.workspace, wiki.boardDocId);
    if (!boardStore || boardStore.readonly) throw new Error('Tasks is unavailable.');
    if (database(boardStore, wiki.boardBlockId)) return boardStore;

    return new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timeout);
        subscription.unsubscribe();
        if (error) reject(error);
        else resolve(boardStore);
      };
      const subscription = boardStore.slots.blockUpdated.subscribe(() => {
        if (database(boardStore, wiki.boardBlockId)) finish();
      });
      const timeout = setTimeout(() => finish(new Error('Tasks did not load.')), 8000);
      try {
        boardStore.load();
      } catch (error) {
        finish(error);
      }
    });
  }

  async function insert({ model }) {
    if (!canInsert({ model })) return;
    const { store } = model;
    let boardStore;
    let rowId;
    let referenceId;
    try {
      boardStore = await loadBoard(store);
      const board = database(boardStore, wiki.boardBlockId);
      const { assignee, dueDate } = taskColumns(board);
      if (!assignee || !dueDate) throw new Error('Tasks fields could not be found.');
      if (store.getBlock(model.id)?.model !== model || !canInsert({ model })) return;
      const anchor = insertionAnchor(model);

      boardStore.captureSync();
      boardStore.transact(() => {
        rowId = boardStore.addBlock('affine:paragraph', {}, board);
        board.props.cells[rowId] = Object.create(null);
      });
      boardStore.captureSync();
      if (!boardStore.getBlock(rowId)) throw new Error('The task could not be created.');

      store.captureSync();
      store.transact(() => {
        [referenceId] = store.addSiblingBlocks(anchor, [{
          flavour: 'affine:embed-synced-doc',
          style: 'syncedDoc',
          pageId: wiki.boardDocId,
          params: { mode: 'page', databaseId: wiki.boardBlockId, databaseRowId: rowId },
        }]);
        if (referenceId && model.text.length === 0 && model.children.length === 0) {
          store.deleteBlock(model);
        }
      });
      store.captureSync();
      if (!store.getBlock(referenceId)) throw new Error('The task could not be inserted.');
    } catch (error) {
      if (rowId && !store.getBlock(referenceId)) {
        boardStore.deleteBlock(rowId);
        const board = database(boardStore, wiki.boardBlockId);
        if (board) delete board.props.cells[rowId];
      }
      console.error('Unable to insert an AFFiNE task', error);
      window.alert(`Could not insert a task. ${help}`);
    }
  }

  function isTask(block) {
    const { pageId, params } = block.model.props;
    return block.store.workspace.id === wiki.workspaceId &&
      pageId === wiki.boardDocId &&
      params?.databaseId === wiki.boardBlockId &&
      typeof params.databaseRowId === 'string';
  }

  function connect(block, boardStore, peopleStore) {
    let connected = subscriptions.get(block);
    if (!connected) {
      connected = new Set();
      subscriptions.set(block, connected);
      block.disposables.add(() => subscriptions.delete(block));
    }
    const update = () => block.requestUpdate();
    for (const store of [boardStore, peopleStore]) {
      if (!store || connected.has(store)) continue;
      connected.add(store);
      const subscription = store.slots.blockUpdated.subscribe(update);
      block.disposables.add(() => subscription.unsubscribe());
      if (!store.loaded) store.load();
    }
  }

  function dateValue(value) {
    if (!Number.isFinite(value)) return '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-');
  }

  function render(block, html) {
    const { workspace } = block.store;
    const boardStore = getStore(workspace, wiki.boardDocId);
    const peopleStore = getStore(workspace, wiki.peopleDocId);
    connect(block, boardStore, peopleStore);
    const board = database(boardStore, wiki.boardBlockId);
    const rowId = block.model.props.params.databaseRowId;
    const row = board?.children.find(child => child.id === rowId);
    const { assignee, dueDate } = taskColumns(board);
    if (!row?.text || !assignee || !dueDate) {
      return html`<p role="status">${boardStore && !boardStore.root ? 'Loading task…' : 'Task unavailable.'}</p>`;
    }

    const nameList = database(peopleStore, wiki.peopleBlockId)?.children ?? [];
    const names = [...new Set(nameList.map(person => person.text?.toString().trim()).filter(Boolean))]
      .sort((left, right) => left.localeCompare(right));
    const listId = `task-assignees-${block.blockId}`;
    const cells = board.props.cells[rowId];
    const readonly = block.store.readonly || boardStore.readonly;
    const setCell = (columnId, value) => {
      if (readonly || !boardStore.getBlock(rowId)) return;
      boardStore.captureSync();
      boardStore.transact(() => {
        board.props.cells[rowId] ??= Object.create(null);
        board.props.cells[rowId][columnId] = { columnId, value };
      });
      boardStore.captureSync();
    };
    const setTitle = event => {
      if (readonly || !boardStore.getBlock(rowId)) return;
      const value = event.currentTarget.value;
      if (value === row.text.toString()) return;
      boardStore.captureSync();
      row.text.replace(0, row.text.length, value);
      boardStore.captureSync();
    };
    const stopEditorEvent = event => event.stopPropagation();
    const inputStyle = 'width:100%;min-width:0;box-sizing:border-box;padding:6px 8px;font:inherit;color:var(--affine-text-primary-color);background:var(--affine-background-primary-color);border:1px solid var(--affine-border-color);border-radius:5px';

    return html`
      <section aria-label="Task" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,130px),1fr));gap:8px 12px;padding:12px;border:1px solid var(--affine-border-color);border-radius:8px;margin:6px 0"
        @pointerdown=${stopEditorEvent}
        @click=${stopEditorEvent}
        @beforeinput=${stopEditorEvent}
        @copy=${stopEditorEvent}
        @cut=${stopEditorEvent}
        @paste=${stopEditorEvent}
        @keydown=${event => {
          if (event.target instanceof HTMLInputElement) {
            event.stopPropagation();
            if (event.key === 'Enter' && event.target.type !== 'date') event.target.blur();
          }
        }}>
        <label>Task
          <input style=${inputStyle} placeholder="What needs to be done?" .value=${row.text.toString()} ?readonly=${readonly} @change=${setTitle}>
        </label>
        <label>Assignee
          <input style=${inputStyle} list=${listId} placeholder="Choose a person" .value=${cells?.[assignee.id]?.value?.toString() ?? ''} ?readonly=${readonly}
            @change=${event => setCell(assignee.id, new row.text.constructor(event.currentTarget.value.trim()))}>
          <datalist id=${listId}>${names.map(name => html`<option .value=${name}></option>`)}</datalist>
        </label>
        <label>Due date
          <input style=${inputStyle} type="date" .value=${dateValue(cells?.[dueDate.id]?.value)} ?readonly=${readonly}
            @change=${event => {
              const value = event.currentTarget.value;
              const date = value ? new Date(`${value}T00:00:00`).getTime() : null;
              if (date === null || Number.isFinite(date)) setCell(dueDate.id, date);
            }}>
        </label>
      </section>`;
  }

  return { canInsert, insert, isTask, render };
}

// Extend the pinned image's editor menu and synced-document renderer. Refuse to
// build against a changed bundle rather than silently dropping the extension.
const tableMenuStart =
  'items:[{name:"Table View",description:"Display items in a table format.",searchAlias:["database"],icon:(0,I.DatabaseTableViewIcon)()';
const taskMenuItem =
  '{name:"Task",description:"Create a task with an assignee and due date.",searchAlias:["todo","to-do"],group:"7_Database@3",icon:(0,I.DatabaseTableViewIcon)(),when:affineTaskEditor.canInsert,action:affineTaskEditor.insert}';
const renderStart = 'renderBlock(){delete this.dataset.nestedEditor;let e=this.syncedDoc,';

function replaceOnce(source, anchor, replacement) {
  const parts = source.split(anchor);
  if (parts.length !== 2) throw new Error(`Unexpected AFFiNE editor bundle near ${anchor}`);
  return parts.join(replacement);
}

for (const [directory, original] of [
  ['static', 'index.b2a3c2ab.js'],
  ['static/mobile', 'index.6b5634ad.js'],
]) {
  const source = readFileSync(join(directory, 'js', original), 'utf8');
  const menu = replaceOnce(source, tableMenuStart, tableMenuStart.replace('items:[', `items:[${taskMenuItem},`));
  const patched = `const affineTaskEditor=(${createTaskEditor.toString()})(${JSON.stringify(wiki)});\n` +
    replaceOnce(menu, renderStart, renderStart.replace('let e=', 'if(affineTaskEditor.isTask(this))return affineTaskEditor.render(this,G.qy);let e='));
  const hash = createHash('sha256').update(patched).digest('hex').slice(0, 12);
  const filename = `index.${hash}.js`;
  writeFileSync(join(directory, 'js', filename), patched);

  for (const reference of ['assets-manifest.json', 'index.html', 'selfhost.html']) {
    const path = join(directory, reference);
    const contents = readFileSync(path, 'utf8');
    if (!contents.includes(original)) throw new Error(`Missing ${original} reference in ${path}`);
    writeFileSync(path, contents.replaceAll(original, filename));
  }
}
