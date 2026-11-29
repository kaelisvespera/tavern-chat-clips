import { excludeOverriddenReaderRules, normalizeReaderRules } from './reader-regex.js';

export async function openReaderRegexDialog({ doc, context, capturedRules, initialRules, parseFile, onApply }) {
    const drafts = {
        capturedRules: capturedRules.map(rule => ({ ...rule })),
        uploadedRules: initialRules.map(rule => ({ ...rule })),
    };
    let scope = drafts.capturedRules.length ? 'capturedRules' : 'uploadedRules';
    let draft = drafts[scope];
    const filters = new Map();
    let importing = false;
    let editing = null;
    const rowErrors = new Map();
    const editButtons = new Map();
    const handleSelector = '[data-th-reader-regex-drag]';
    let sortable;
    const describeRule = rule => rule.scriptName || rule.name || '未命名正则';
    const groupKey = rule => `group:${rule.group || ''}`;

    function action(text, name = text) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'menu_button';
        button.textContent = text;
        button.setAttribute('aria-label', name);
        button.title = name;
        button.style.cssText = 'flex:none;min-height:32px;margin:0;';
        return button;
    }

    const content = doc.createElement('div');
    content.className = 'th-reader-regex-dialog';
    content.style.cssText = 'display:grid;gap:10px;min-width:0;text-align:start;';
    const heading = doc.createElement('h3');
    heading.textContent = '阅读正则';
    heading.style.margin = '0';
    const description = doc.createElement('p');
    description.style.margin = '0';
    const scopes = doc.createElement('div');
    scopes.setAttribute('role', 'group');
    scopes.setAttribute('aria-label', '正则作用范围');
    scopes.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
    const scopesByKey = new Map([
        ['capturedRules', '本条收藏'],
        ['uploadedRules', '共享正则'],
    ].map(([key, title]) => {
        const button = action(title);
        button.style.minHeight = '36px';
        button.setAttribute('data-th-reader-regex-scope', key);
        button.addEventListener('click', () => selectScope(key));
        scopes.append(button);
        return [key, { title, button }];
    }));

    const choose = action('导入正则 JSON');
    choose.style.cssText = 'width:fit-content;min-height:36px;margin:0;';
    choose.autofocus = true;
    const create = action('新建正则');
    create.style.minHeight = '36px';
    const moveVisible = action('全部移到共享');
    moveVisible.style.minHeight = '36px';
    moveVisible.setAttribute('data-th-reader-regex-move-visible', '');
    moveVisible.addEventListener('click', () => {
        moveToShared(draft.filter(rule => filter.value === 'all' || groupKey(rule) === filter.value));
    });
    const addActions = doc.createElement('div');
    addActions.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
    addActions.append(choose, create, moveVisible);
    const fileInput = doc.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.multiple = true;
    fileInput.hidden = true;
    fileInput.setAttribute('data-th-reader-regex-files', '');
    fileInput.setAttribute('aria-label', '选择正则 JSON 文件');

    const library = doc.createElement('div');
    library.style.cssText = 'display:grid;gap:8px;min-width:0;';
    const groupLabel = doc.createElement('label');
    groupLabel.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;';
    groupLabel.append('分组');
    const filter = doc.createElement('select');
    filter.className = 'text_pole';
    filter.setAttribute('aria-label', '按分组筛选');
    filter.style.cssText = 'flex:1;min-width:0;margin:0;';
    groupLabel.append(filter);

    const empty = doc.createElement('p');
    empty.style.margin = '0';
    const dragStyle = doc.createElement('style');
    dragStyle.textContent = `
        .th-reader-regex-dialog [hidden] { display:none !important; }
        .th-reader-regex-dialog [data-th-reader-regex-drag] { cursor:grab; touch-action:none; user-select:none; }
        .th-reader-regex-dialog .ui-sortable-helper [data-th-reader-regex-drag] { cursor:grabbing; }
        .th-reader-regex-dialog .th-reader-regex-placeholder {
            visibility:visible !important;
            outline:1px dashed var(--SmartThemeQuoteColor,currentColor);
            outline-offset:-2px;
        }
    `;
    const list = doc.createElement('ol');
    list.setAttribute('aria-label', '正则应用顺序');
    list.style.cssText = 'margin:0;padding-inline-start:1.5em;max-height:min(38vh,18rem);overflow:auto;overscroll-behavior:contain;';
    const status = doc.createElement('div');
    status.setAttribute('role', 'status');
    const error = doc.createElement('div');
    error.setAttribute('role', 'alert');
    error.style.overflowWrap = 'anywhere';

    const editor = doc.createElement('section');
    editor.style.display = 'none';
    editor.setAttribute('aria-label', '编辑正则');
    const editorTitle = doc.createElement('h4');
    editorTitle.textContent = '编辑正则';
    editorTitle.style.margin = '0';
    editor.append(editorTitle);

    function updateRule(property, value) {
        if (!editing) return;
        editing[property] = value;
        rowErrors.delete(editing);
        clearEditorError();
    }

    const fields = [
        ['scriptName', '规则名称'],
        ['group', '分组'],
        ['findRegex', '查找正则', 2],
        ['replaceString', '替换内容', 5],
        ['trimStrings', '裁剪字符串（每行一项）', 2],
    ].map(([property, title, rows]) => {
        const label = doc.createElement('label');
        label.style.cssText = 'display:grid;gap:3px;min-width:0;';
        label.append(title);
        const input = doc.createElement(rows ? 'textarea' : 'input');
        if (rows) input.rows = rows;
        else input.type = 'text';
        if (property === 'group') input.placeholder = '未分组';
        input.className = 'text_pole';
        input.style.cssText = 'box-sizing:border-box;width:100%;min-width:0;margin:0;';
        input.spellcheck = false;
        input.addEventListener('input', () => {
            if (property === 'trimStrings') updateRule(property, input.value.split(/\r?\n/).filter(value => value.length > 0));
            else updateRule(property, property === 'group' ? input.value.trim() : input.value);
        });
        label.append(input);
        editor.append(label);
        return { input, property };
    });
    const regexField = fields.find(field => field.property === 'findRegex').input;
    const enabledLabel = doc.createElement('label');
    enabledLabel.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const enabled = doc.createElement('input');
    enabled.type = 'checkbox';
    enabled.addEventListener('change', () => updateRule('disabled', !enabled.checked));
    enabledLabel.append(enabled, '启用规则');
    const editorError = doc.createElement('div');
    editorError.id = 'th-reader-regex-editor-error';
    editorError.setAttribute('role', 'alert');
    const done = action('完成编辑');
    done.style.justifySelf = 'start';
    done.addEventListener('click', () => {
        const rule = editing;
        editing = null;
        editor.style.display = 'none';
        library.style.display = 'grid';
        updateList();
        (editButtons.get(rule) ?? filter).focus();
    });
    const moveOne = action('移到共享');
    moveOne.setAttribute('data-th-reader-regex-move', '');
    moveOne.addEventListener('click', () => {
        if (editing) moveToShared([editing]);
    });
    const editActions = doc.createElement('div');
    editActions.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
    editActions.append(done, moveOne);
    editor.append(enabledLabel, editorError, editActions);

    function clearEditorError() {
        editorError.textContent = '';
        regexField.removeAttribute('aria-invalid');
        regexField.removeAttribute('aria-describedby');
    }

    function openEditor(rule) {
        editing = rule;
        moveOne.hidden = scope !== 'capturedRules';
        library.style.display = 'none';
        editor.style.cssText = 'display:grid;gap:8px;min-width:0;';
        clearEditorError();
        for (const { input, property } of fields) {
            input.value = property === 'trimStrings' ? (rule.trimStrings ?? []).join('\n') : (rule[property] ?? '');
        }
        enabled.checked = !rule.disabled;
        if (rowErrors.has(rule)) {
            editorError.textContent = rowErrors.get(rule);
            regexField.setAttribute('aria-invalid', 'true');
            regexField.setAttribute('aria-describedby', editorError.id);
            regexField.focus();
        } else {
            fields[0].input.focus();
        }
    }

    function updateScopeButtons() {
        for (const [key, { title, button }] of scopesByKey) {
            const active = key === scope;
            const count = drafts[key].length;
            button.textContent = title + '（' + count + '）';
            button.setAttribute('aria-label', title + '，' + count + ' 条');
            button.setAttribute('aria-pressed', String(active));
            button.style.borderColor = active ? 'var(--SmartThemeQuoteColor, currentColor)' : '';
            button.style.fontWeight = active ? '700' : '';
        }
    }

    function selectScope(nextScope) {
        if (nextScope === scope) return;
        filters.set(scope, filter.value);
        scope = nextScope;
        draft = drafts[scope];
        editing = null;
        editor.style.display = 'none';
        library.style.display = 'grid';
        status.textContent = '';
        error.textContent = '';
        updateList(filters.get(scope) ?? 'all');
    }

    function moveToShared(rules) {
        if (scope !== 'capturedRules' || !rules.length) return;
        const moving = new Set(rules);
        const shared = excludeOverriddenReaderRules(drafts.uploadedRules, rules);
        const replaced = drafts.uploadedRules.length - shared.length;
        drafts.capturedRules = draft.filter(rule => !moving.has(rule));
        drafts.uploadedRules = shared.concat(rules);
        const group = groupKey(rules[0]);
        filters.set('uploadedRules', rules.every(rule => groupKey(rule) === group) ? group : 'all');
        selectScope('uploadedRules');
        status.textContent = `已移入 ${rules.length} 条，点击「应用」保存。`
            + (replaced ? `其中 ${replaced} 条替换了已有的同一规则。` : '');
        editButtons.get(rules[0])?.focus();
    }

    function commitOrder(moved) {
        const rows = Array.from(list.children);
        const originalSlots = rows.map(row => row.value - 1);
        const ordered = originalSlots.map(index => draft[index]);
        // A group filter exposes only some slots in the full execution order.
        originalSlots.sort((left, right) => left - right);
        rows.forEach((row, index) => {
            const slot = originalSlots[index];
            draft[slot] = ordered[index];
            row.value = slot + 1;
        });
        status.textContent = `${describeRule(draft[moved.value - 1])}已移到第 ${moved.value} 条。`;
    }

    function updateList(selected = filter.value) {
        updateScopeButtons();
        description.textContent = scope === 'capturedRules'
            ? '只用于本条收藏。按住规则左侧的手柄可调整执行顺序。'
            : '用于所有收藏的阅览和截图。按住规则左侧的手柄可调整执行顺序。';
        empty.textContent = scope === 'capturedRules' ? '本条收藏暂无正则。' : '暂无共享正则，可从「本条收藏」移入。';
        const groups = new Map(draft.map(rule => [groupKey(rule), rule.group || '未分组']));
        const options = [['all', '全部分组'], ...groups].map(([value, label]) => {
            const option = doc.createElement('option');
            option.value = value;
            option.textContent = label;
            return option;
        });
        filter.replaceChildren(...options);
        filter.value = groups.has(selected) ? selected : 'all';
        groupLabel.style.display = draft.length ? 'flex' : 'none';
        const positions = draft.map((_, index) => index)
            .filter(index => filter.value === 'all' || groupKey(draft[index]) === filter.value);
        list.hidden = draft.length === 0;
        empty.hidden = draft.length > 0;
        moveVisible.hidden = scope !== 'capturedRules' || !positions.length;
        const moveLabel = filter.value === 'all' ? '全部移到共享' : '本组移到共享';
        moveVisible.textContent = moveLabel;
        moveVisible.setAttribute('aria-label', moveLabel);
        moveVisible.title = moveLabel;
        editButtons.clear();
        list.replaceChildren(...positions.map(index => {
            const rule = draft[index];
            const item = doc.createElement('li');
            item.value = index + 1;
            item.style.cssText = 'padding:4px 0;';
            const row = doc.createElement('div');
            row.style.cssText = 'display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:4px 6px;min-width:0;';
            const name = doc.createElement('span');
            const ruleName = describeRule(rule);
            name.textContent = ruleName + (rule.disabled ? '（已停用）' : '') + (rule.group ? ` · ${rule.group}` : '');
            name.style.cssText = 'min-width:0;overflow-wrap:anywhere;';
            const controls = doc.createElement('div');
            controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin-inline-start:auto;';
            const handle = action('☰', `拖动排序 ${ruleName}`);
            handle.classList.add('drag-handle');
            handle.style.minWidth = '40px';
            handle.style.minHeight = '44px';
            handle.setAttribute('data-th-reader-regex-drag', '');
            handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
            handle.disabled = positions.length < 2;
            handle.addEventListener('keydown', event => {
                const down = event.key === 'ArrowDown';
                if (!down && event.key !== 'ArrowUp') return;
                event.preventDefault();
                const sibling = down ? item.nextElementSibling : item.previousElementSibling;
                if (!sibling) return;
                if (down) sibling.after(item);
                else sibling.before(item);
                commitOrder(item);
                handle.focus();
            });
            const edit = action('编辑', `编辑 ${ruleName}`);
            const remove = action('移除', `移除 ${ruleName}`);
            edit.addEventListener('click', () => openEditor(rule));
            remove.addEventListener('click', () => {
                draft.splice(item.value - 1, 1);
                rowErrors.delete(rule);
                status.textContent = '';
                updateList();
                choose.focus();
            });
            controls.append(edit, remove);
            row.append(handle, name, controls);
            item.append(row);
            if (rowErrors.has(rule)) {
                const note = doc.createElement('div');
                note.textContent = rowErrors.get(rule);
                note.style.overflowWrap = 'anywhere';
                item.append(note);
            }
            editButtons.set(rule, edit);
            return item;
        }));
    }

    filter.addEventListener('change', () => updateList());
    create.addEventListener('click', () => {
        const rule = {
            scriptName: '', group: '', findRegex: '', replaceString: '', trimStrings: [],
            placement: [1, 2, 3], markdownOnly: true, promptOnly: false, disabled: false,
        };
        draft.push(rule);
        updateScopeButtons();
        openEditor(rule);
    });
    choose.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const files = Array.from(fileInput.files ?? []);
        fileInput.value = '';
        if (!files.length) return;
        const destination = scope;
        importing = true;
        choose.disabled = true;
        status.textContent = '正在读取正则文件…';
        error.textContent = '';
        const failed = [];
        let added = 0;
        for (const file of files) {
            try {
                const parsed = await parseFile(file);
                if (!parsed.length) {
                    failed.push(file.name);
                    continue;
                }
                drafts[destination].push(...parsed);
                added += parsed.length;
            } catch {
                failed.push(file.name);
            }
        }
        importing = false;
        choose.disabled = false;
        status.textContent = added ? '已在「' + scopesByKey.get(destination).title + '」添加 ' + added + ' 条正则。' : '';
        if (failed.length) error.textContent = `未能导入 ${failed.join('、')}。请选择酒馆导出的正则 JSON。`;
        if (added) filters.set(destination, 'all');
        updateList(added && destination === scope ? 'all' : filter.value);
    });

    library.append(addActions, fileInput, groupLabel, empty, list);
    content.append(dragStyle, heading, scopes, description, library, editor, status, error);
    updateList();
    return await context.callGenericPopup(content, context.POPUP_TYPE.CONFIRM, '', {
        label: heading,
        okButton: '应用',
        cancelButton: '取消',
        leftAlign: true,
        allowVerticalScrolling: true,
        onOpen() {
            sortable = doc.defaultView.jQuery(list).sortable({
                items: '> li',
                handle: handleSelector,
                cancel: `input, textarea, select, option, button:not(${handleSelector})`,
                axis: 'y',
                distance: 4,
                tolerance: 'pointer',
                placeholder: 'th-reader-regex-placeholder',
                forcePlaceholderSize: true,
                update(_event, ui) {
                    commitOrder(ui.item[0]);
                },
            });
        },
        onClose() {
            sortable?.sortable('destroy');
        },
        async onClosing(popup) {
            if (popup.result !== context.POPUP_RESULT.AFFIRMATIVE) return true;
            if (importing) return false;
            const normalized = {};
            for (const [key, rules] of Object.entries(drafts)) {
                try {
                    normalized[key] = normalizeReaderRules(rules);
                } catch (failure) {
                    selectScope(key);
                    const rule = rules[failure.ruleIndex];
                    if (rule) {
                        rowErrors.set(rule, failure.message);
                        error.textContent = '';
                        openEditor(rule);
                    } else {
                        error.textContent = failure.message;
                    }
                    return false;
                }
            }
            try {
                if (await onApply(normalized) !== false) return true;
            } catch {
                // Keep the drafts available when saving fails.
            }
            error.textContent = '未能保存阅读正则，请重试。';
            return false;
        },
    });
}
