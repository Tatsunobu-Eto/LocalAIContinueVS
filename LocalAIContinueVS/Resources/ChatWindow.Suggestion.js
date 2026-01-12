/**
 * ChatWindow.Suggestion.js
 * オートコンプリート、ファイルチップ機能
 * 
 * 概要:
 * ユーザーが入力エリアで「@」を入力した際にファイル名の候補を表示し、
 * 選択されたファイルを「チップ」として画面上に管理・表示するためのスクリプトです。
 */

// 全ファイル名のリスト（オートコンプリートの候補元）
let allFiles = [];
// 現在選択されているファイル名のリスト（チップとして表示中）
let selectedFiles = [];
// 現在フォーカスが当たっているサジェスト項目のインデックス（キーボード操作用）
let currentSuggestionIndex = -1;

// DOM要素の取得
const suggestionBox = document.getElementById('suggestion-box');
const inputArea = document.getElementById('prompt');

/**
 * ファイルリストを更新する関数
 * 外部から呼び出され、オートコンプリートの候補となる全ファイルリストを設定します。
 * 
 * @param {Array<string>} files - ファイル名の配列
 */
function updateFileList(files) {
    allFiles = files;
    console.log("Files loaded:", allFiles.length);
}

/**
 * 入力エリアの入力イベントリスナー
 * テキスト入力時に「@」を検出し、サジェストボックスの表示・非表示を制御します。
 */
inputArea.addEventListener('input', function (e) {
    const val = this.value;
    const cursorPos = this.selectionStart;

    // カーソル位置までのテキストを取得
    const textBeforeCursor = val.substring(0, cursorPos);
    // 直近の「@」の位置を探す
    const lastAtPos = textBeforeCursor.lastIndexOf('@');

    // 「@」が見つかった場合の処理
    if (lastAtPos !== -1) {
        // 「@」以降の文字列をクエリとして抽出
        const query = textBeforeCursor.substring(lastAtPos + 1);

        // クエリに空白や改行が含まれている場合は、コマンド入力中ではないと判断しサジェストを隠す
        if (query.includes(' ') || query.includes('\n')) {
            hideSuggestions(); return;
        }
        // 条件を満たす場合、サジェストを表示する
        showSuggestions(query, lastAtPos);
    } else {
        // 「@」がない場合はサジェストを隠す
        hideSuggestions();
    }
});

/**
 * 入力エリアのキーダウンイベントリスナー
 * サジェスト表示中のキーボードナビゲーション（矢印キー、Enter、Esc）と、
 * メッセージ送信（Enter）を制御します。
 */
inputArea.addEventListener('keydown', function (e) {
    // 現在表示されているサジェスト項目を取得
    const suggestions = suggestionBox.querySelectorAll('.suggestion-item');
    // サジェストが表示されており、かつ項目が存在するか判定
    const isSuggestionVisible = suggestionBox.style.display === 'block' && suggestions.length > 0;

    if (isSuggestionVisible) {
        if (e.key === 'ArrowDown') {
            // 下矢印: 選択インデックスを一つ進める
            e.preventDefault(); currentSuggestionIndex++;
            // 末尾を超えたら先頭に戻る（ループ）
            if (currentSuggestionIndex >= suggestions.length) currentSuggestionIndex = 0;
            updateActiveSuggestion(suggestions); return;
        } else if (e.key === 'ArrowUp') {
            // 上矢印: 選択インデックスを一つ戻す
            e.preventDefault(); currentSuggestionIndex--;
            // 先頭より前に行ったら末尾に移動する（ループ）
            if (currentSuggestionIndex < 0) currentSuggestionIndex = suggestions.length - 1;
            updateActiveSuggestion(suggestions); return;
        } else if (e.key === 'Enter') {
            // Enterキー: 現在選択中のサジェストを確定する
            e.preventDefault();
            // インデックスが未選択(-1)の場合は先頭(0)を選択とする
            const index = currentSuggestionIndex >= 0 ? currentSuggestionIndex : 0;
            if (index < suggestions.length) suggestions[index].click();
            return;
        } else if (e.key === 'Escape') {
            // Escキー: サジェストをキャンセルして閉じる
            hideSuggestions(); e.preventDefault(); return;
        }
    }

    // サジェスト操作以外のEnterキー（かつShiftなし）はメッセージ送信とする
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault(); sendMessage();
    }
});

/**
 * サジェスト項目のハイライト表示を更新する関数
 * キーボード操作に合わせて、対象のDOM要素にactiveクラスを付与し、スクロール位置を調整します。
 * 
 * @param {NodeList} suggestions - 現在表示されているサジェスト項目のDOMリスト
 */
function updateActiveSuggestion(suggestions) {
    // 全ての項目からactiveクラスを除去
    suggestions.forEach(el => el.classList.remove('active'));

    // 現在のインデックスが有効範囲内であればactiveクラスを付与
    if (currentSuggestionIndex >= 0 && currentSuggestionIndex < suggestions.length) {
        suggestions[currentSuggestionIndex].classList.add('active');
        // キー操作で見切れないようにスクロール位置を合わせる
        suggestions[currentSuggestionIndex].scrollIntoView({ block: 'nearest' });
    }
}

/**
 * サジェスト候補を表示する関数
 * 入力されたクエリに基づいて候補を絞り込み、DOM要素を生成して表示します。
 * 
 * @param {string} query - 「@」以降に入力された検索文字列
 * @param {number} atIndex - テキスト全体における「@」の位置インデックス
 */
function showSuggestions(query, atIndex) {
    currentSuggestionIndex = -1; // 選択状態をリセット
    // 大文字小文字を区別せず、クエリを含むファイルをフィルタリング
    const matches = allFiles.filter(f => f.toLowerCase().includes(query.toLowerCase()));

    // 一致する候補がない場合は非表示にして終了
    if (matches.length === 0) { hideSuggestions(); return; }

    // サジェストボックスの中身をクリアして表示状態にする
    suggestionBox.innerHTML = '';
    suggestionBox.style.display = 'block';

    // マッチした候補ごとにDOM要素を作成
    matches.forEach(file => {
        const div = document.createElement('div'); div.className = 'suggestion-item'; div.innerText = file;
        // クリック時の動作を設定
        div.onclick = () => { selectSuggestion(file, atIndex, query.length); };
        suggestionBox.appendChild(div);
    });
}

/**
 * サジェスト項目が選択された時の処理
 * 入力テキストから検索クエリ（@xxx）を削除し、ファイルチップを追加します。
 * 
 * @param {string} fileName - 選択されたファイル名
 * @param {number} atIndex - 「@」の位置
 * @param {number} queryLen - 入力されていたクエリの長さ
 */
function selectSuggestion(fileName, atIndex, queryLen) {
    const val = inputArea.value;
    // 「@」より前のテキスト
    const before = val.substring(0, atIndex);
    // 「@」+クエリ文字数+1(文字数調整) より後のテキスト
    const after = val.substring(atIndex + 1 + queryLen);

    // 入力エリアの値を更新（@xxx部分を削除）
    inputArea.value = before + after;

    // チップを追加
    addFileChip(fileName);
    // サジェストを隠して入力エリアにフォーカスを戻す
    hideSuggestions(); inputArea.focus();
}

/**
 * サジェストボックスを非表示にする関数
 */
function hideSuggestions() { suggestionBox.style.display = 'none'; }

/**
 * ファイルチップを追加表示する関数
 * 選択済みリストにない場合のみ、チップのDOM要素を作成して追加します。
 * 
 * @param {string} fileName - 追加するファイル名
 */
function addFileChip(fileName) {
    // 既に選択済みのファイルなら何もしない（重複防止）
    if (selectedFiles.includes(fileName)) return;

    // 配列に追加
    selectedFiles.push(fileName);

    // チップのDOM作成
    const chip = document.createElement('div');
    chip.className = 'file-chip';
    chip.setAttribute('data-file', fileName);
    // ファイル名と削除ボタン(×)を含むHTMLを設定
    chip.innerHTML = `<span>📄 ${fileName}</span><span class="remove-btn" onclick="removeFileChip('${fileName}')">×</span>`;

    // 親要素に追加
    document.getElementById('file-chips').appendChild(chip);
}

/**
 * ファイルチップを削除するグローバル関数
 * HTML内のonclick属性から呼び出せるようにwindowオブジェクトに登録されています。
 * 
 * @param {string} fileName - 削除するファイル名
 */
window.removeFileChip = function (fileName) {
    // 配列から該当ファイルを削除
    selectedFiles = selectedFiles.filter(f => f !== fileName);
    // DOMから該当チップを削除
    const chip = document.querySelector(`.file-chip[data-file="${fileName}"]`);
    if (chip) chip.remove();
}

/**
 * 全てのファイルチップを削除する関数
 * 選択状態をリセットし、表示エリアを空にします。
 */
function clearFileChips() {
    selectedFiles = [];
    document.getElementById('file-chips').innerHTML = '';
}