/**
 * ChatWindow.js
 * 
 * このスクリプトは、LocalAIContinueVS拡張機能のチャットウィンドウ（WebView2）内で動作します。
 * ユーザーインターフェースの制御、LLMとの通信（C#側へのメッセージ送信）、
 * レスポンスのレンダリング、およびコード操作機能を提供します。
 */

// --- グローバル変数 ---

/** 現在選択されているモデル名 */
let currentModel = '';

/** AIが回答を生成中かどうかを示すフラグ */
let isStreaming = false;

/** 現在ストリーミング中のメッセージを表示しているDOM要素 */
let streamingMessageDiv = null;

/** ストリーミングで受信した全コンテンツを蓄積する変数 */
let fullStreamingContent = '';

/** 生成開始時間（パフォーマンス計測用） */
let startTime = 0;

/** 生成文字数（パフォーマンス計測用） */
let charCount = 0;

// --- コマンド定数 ---
// C#側 (ChatWindowControl.xaml.cs) と同期しているコマンド文字列。
// ビルド時に ChatUiGenerator によって実際の値に置換されるか、または固定値として使用されます。

const CMD_CONNECT = "__CMD_CONNECT__";
const CMD_CANCEL = "__CMD_CANCEL__";
const CMD_INSERT = "__CMD_INSERT__";
const CMD_REPLACE = "__CMD_REPLACE__";
const CMD_APPLY = "__CMD_APPLY__";
const CMD_NEWFILE = "__CMD_NEWFILE__";
const CMD_GETMODELS = "__CMD_GETMODELS__";
const CMD_COPY = "__CMD_COPY__";
const CMD_SEPARATOR = "__CMD_SEPARATOR__";
const CMD_CLEAR = "__CMD_CLEAR__";

// --- DOM要素の参照 ---
const history = document.getElementById('chat-history');
const input = document.getElementById('prompt');
const sendBtn = document.getElementById('send-btn');
const stopBtn = document.getElementById('stop-btn');
const statusDiv = document.getElementById('stream-status');

/**
 * プロバイダー変更時にデフォルトポートを自動設定する関数
 * LM StudioとOllamaでデフォルトのポートが異なるため、ユーザーの利便性のために切り替えます。
 */
function updateDefaultPort() {
    const provider = document.getElementById('config-provider').value;
    const urlInput = document.getElementById('config-url');
    
    // プロバイダーに応じたポート番号の自動修正
    if (provider === 'lmstudio') {
        // Ollamaポート(11434)が含まれていたらLM Studioポート(1234)へ
        if (urlInput.value.includes('11434')) urlInput.value = 'http://localhost:1234';
    } else {
        // 逆のパターン
        if (urlInput.value.includes('1234')) urlInput.value = 'http://localhost:11434';
    }
    
    // プロバイダー変更に合わせてモデル一覧も更新
    refreshModels();
}

/**
 * モデル一覧をサーバーから再取得する関数
 * プロバイダーとURLが入力されている場合、C#側に取得リクエストを送信します。
 */
window.refreshModels = function() {
    const provider = document.getElementById('config-provider').value;
    const url = document.getElementById('config-url').value;
    const btn = document.querySelector('button[title="Refresh Models"]');
    
    // ボタンを一時的に無効化（連打防止）
    if (btn) {
        btn.disabled = true;
        btn.innerText = '...';
    }

    if (provider && url) {
        // C#側にモデル取得リクエストを送信
        window.chrome.webview.postMessage(CMD_GETMODELS + provider + CMD_SEPARATOR + url);
    } else {
        // URL等が未入力の場合はボタンを復帰
        if(btn) {
             btn.disabled = false;
             btn.innerText = '↻';
        }
    }
}

/**
 * C#側からモデル一覧取得完了時に呼び出されるコールバック関数
 * @param {string[]} models - 取得されたモデル名のリスト
 */
window.onModelsFetched = function(models) {
    const select = document.getElementById('config-model');
    const currentVal = select.value;
    
    // リフレッシュボタンの状態復帰
    const btn = document.querySelector('button[title="Refresh Models"]');
    if (btn) {
        btn.disabled = false;
        btn.innerText = '↻';
    }

    // 選択肢をクリア
    select.innerHTML = '';
    
    // モデルが見つからなかった場合の処理
    if (!models || models.length === 0) {
        const opt = document.createElement('option');
        opt.text = "No models found";
        select.add(opt);
        
        // 現在設定されている値があれば、それを維持するためのオプションを追加（手入力値などの保護）
        if(currentVal && currentVal !== "No models found") {
             const keepOpt = document.createElement('option');
             keepOpt.value = currentVal;
             keepOpt.text = currentVal + " (Current)";
             select.add(keepOpt);
             select.value = currentVal;
        }
        return;
    }

    // 取得したモデルを選択肢に追加
    models.forEach(m => {
        const opt = document.createElement('option');
        opt.value = m;
        opt.text = m;
        select.add(opt);
    });

    // 以前選択していたモデルがリストにあればそれを再選択、なければ先頭を選択
    if (models.includes(currentVal)) {
        select.value = currentVal;
    } else if (models.length > 0) {
        select.selectedIndex = 0;
    }
}

// URL入力欄からフォーカスが外れたら自動的にモデルを更新
document.getElementById('config-url').addEventListener('blur', refreshModels);

/**
 * 「Connect & Start」ボタン押下時の処理
 * 設定値を検証し、C#側に接続リクエストを送信します。
 */
function tryConnect() {
    const provider = document.getElementById('config-provider').value;
    const url = document.getElementById('config-url').value;
    const model = document.getElementById('config-model').value;
    const btn = document.getElementById('connect-btn');

    if (!url || !model) { 
        document.getElementById('error-msg').innerText = 'Please enter URL and Model.'; 
        return; 
    }

    // UI更新と送信
    document.getElementById('error-msg').innerText = '';
    btn.disabled = true; 
    btn.innerText = 'Connecting...';
    window.chrome.webview.postMessage(CMD_CONNECT + provider + CMD_SEPARATOR + url + CMD_SEPARATOR + model);
}

/**
 * チャット画面から設定画面に戻る処理
 */
function returnToSetup() {
    document.getElementById('chat-screen').style.display = 'none';
    document.getElementById('setup-screen').style.display = 'flex';
    
    // 接続ボタンの状態をリセット
    const btn = document.getElementById('connect-btn');
    btn.disabled = false; 
    btn.innerText = 'Update Connection';
    document.getElementById('error-msg').innerText = '';
}

/**
 * C#側から接続結果が返ってきた時に呼び出されるコールバック
 * @param {boolean} success - 接続成功ならtrue
 * @param {string} modelName - 接続したモデル名
 * @param {string} errorMessage - エラー時のメッセージ
 */
function onConnectionResult(success, modelName, errorMessage) {
    const btn = document.getElementById('connect-btn');
    if (success) {
        // 成功時：チャット画面へ遷移
        currentModel = modelName;
        document.getElementById('display-model-name').innerText = modelName;
        document.getElementById('setup-screen').style.display = 'none';
        document.getElementById('chat-screen').style.display = 'flex';
        btn.disabled = false; 
        btn.innerText = 'Connect & Start';
    } else {
        // 失敗時：エラー表示
        document.getElementById('error-msg').innerText = errorMessage || 'Connection failed. Check Server.';
        btn.disabled = false; 
        btn.innerText = 'Connect & Start';
    }
}

/**
 * 生成中のUI状態を切り替える関数
 * @param {boolean} isGenerating - 生成中ならtrue
 */
function setUiState(isGenerating) {
    if (isGenerating) {
        input.disabled = true;
        sendBtn.style.display = 'none'; 
        stopBtn.style.display = 'block';
    } else {
        input.disabled = false;
        sendBtn.disabled = false; 
        sendBtn.style.display = 'block'; 
        stopBtn.style.display = 'none';
        input.focus();
    }
}

/**
 * メッセージ送信処理
 */
function sendMessage() {
    const text = input.value.trim();
    // ファイルもテキストもない場合は送信しない
    if ((!text && selectedFiles.length === 0) || isStreaming) return;

    // ユーザーメッセージを表示
    // addMessageにはテキストのみ表示し、ファイルコンテキストは後でC#からのコールバック(updateLastUserMessage)で反映される
    let displayText = text;
    if (!text && selectedFiles.length > 0) {
        displayText = "(Context only)";
    }
    addMessage(displayText, 'user', false);

    input.value = '';
    setUiState(true);
    
    // 送信データの構築
    // 選択されたファイル(@filename)をテキストの先頭に結合して送信する
    let payloadText = text;
    if (selectedFiles.length > 0) {
        const fileContext = selectedFiles.map(f => '@' + f).join(' ');
        payloadText = fileContext + '\n' + text;
    }

    // 送信後はチップをクリア
    clearFileChips();
    
    // C#側に送信（モデル名とプロンプト）
    window.chrome.webview.postMessage(currentModel + CMD_SEPARATOR + payloadText);
}

/**
 * 生成キャンセル処理
 */
function cancelGeneration() {
    if (isStreaming) {
        window.chrome.webview.postMessage(CMD_CANCEL);
        statusDiv.innerText = 'Cancelling...';
    }
}

/**
 * C#側から生成開始が通知された時の処理
 * AIのメッセージボックスを作成し、ストリーミング受信の準備をします。
 */
function startStream() {
    isStreaming = true;
    fullStreamingContent = '';
    charCount = 0;
    startTime = Date.now();

    const div = document.createElement('div');
    div.className = 'message ai';
    history.appendChild(div);
    streamingMessageDiv = div;

    statusDiv.style.display = 'block';
    updateStatus();
}

/**
 * ストリーミングでテキスト断片を受信した時の処理
 * @param {string} text - 受信したテキストチャンク
 */
function streamChunk(text) {
    if (!streamingMessageDiv) return;
    fullStreamingContent += text;
    charCount += text.length;

    // 現在の受信内容をMarkdownとしてレンダリング
    // コードブロックが閉じられていない場合の崩れを防ぐため、バッククォートの数をチェックして閉じる
    let renderText = fullStreamingContent;
    const backtickCount = (renderText.match(/```/g) || []).length;
    if (backtickCount % 2 !== 0) renderText += '\n```';

    streamingMessageDiv.innerHTML = formatResponse(renderText);
    history.scrollTop = history.scrollHeight;
    updateStatus();
}

/**
 * 生成完了時の処理
 */
function endStream() {
    if (!streamingMessageDiv) return;
    // 最終的な内容でレンダリング
    streamingMessageDiv.innerHTML = formatResponse(fullStreamingContent);
    
    // Markdown原文をデータ属性に保存（コピー機能用）
    streamingMessageDiv.setAttribute('data-markdown', encodeURIComponent(fullStreamingContent));

    // メッセージ下部のアクションバー（Copy Text/Markdown）を追加
    addMessageActions(streamingMessageDiv);

    finishGeneration('Done');
}

/**
 * メッセージ下部にアクションボタン（コピー機能など）を追加するヘルパー
 * @param {HTMLElement} div - 対象のメッセージ要素
 */
function addMessageActions(div) {
    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'message-actions';
    actionsDiv.style.marginTop = '10px';
    actionsDiv.style.borderTop = '1px solid #444';
    actionsDiv.style.paddingTop = '5px';
    actionsDiv.innerHTML = `
        <button class="action-btn" onclick="copyMessageText(this)" style="font-size:0.8em; padding:2px 5px;">Copy Text</button>
        <button class="action-btn" onclick="copyMessageMarkdown(this)" style="font-size:0.8em; padding:2px 5px;">Copy Markdown</button>
    `;
    div.appendChild(actionsDiv);
}

/**
 * 生成がキャンセルされた場合のUI更新
 */
function cancelStreamUI() {
    if (streamingMessageDiv) streamingMessageDiv.innerHTML = formatResponse(fullStreamingContent + ' [Cancelled]');
    finishGeneration('Generation Stopped');
}

/**
 * エラー発生時の表示処理
 * @param {string} text - エラーメッセージ
 */
function showError(text) {
    if (!streamingMessageDiv) {
        const div = document.createElement('div');
        div.className = 'message error';
        history.appendChild(div);
        streamingMessageDiv = div;
    } else {
        streamingMessageDiv.classList.add('error');
    }
    streamingMessageDiv.innerText = '⚠️ ' + text;
    finishGeneration('Error Occurred');
}

/**
 * 生成終了時の共通処理（状態リセット、ステータス表示など）
 */
function finishGeneration(statusMsg) {
    isStreaming = false;
    streamingMessageDiv = null;
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    statusDiv.innerText = `${statusMsg}. (${charCount} chars in ${elapsed}s)`;
    setTimeout(() => { if (!isStreaming) statusDiv.style.display = 'none'; }, 3000);
    setUiState(false);
    history.scrollTop = history.scrollHeight;
}

/**
 * 生成ステータス（経過時間、文字数）の更新
 */
function updateStatus() {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    statusDiv.innerText = `Generating... | ${charCount} chars | ${elapsed}s elapsed`;
}

/**
 * メッセージをDOMに追加する関数
 * @param {string} content - メッセージ内容
 * @param {string} type - 'user' or 'ai'
 * @param {boolean} isHtml - HTMLとして扱うか
 * @returns {HTMLElement} 作成されたdiv要素
 */
function addMessage(content, type, isHtml = false) {
    const div = document.createElement('div');
    div.className = 'message ' + type;
    if (isHtml) div.innerHTML = content;
    else div.innerText = content;
    history.appendChild(div);
    history.scrollTop = history.scrollHeight;
    return div;
}

// --- Marked ライブラリの設定 ---
const renderer = new marked.Renderer();

/**
 * コードブロックのレンダリングカスタマイズ
 * コードブロックにアクションボタン（Insert, Copy等）を追加します。
 */
renderer.code = function(codeOrObj, language) {
    let code = '';
    // markedのバージョンによる引数の違いを吸収
    if (typeof codeOrObj === 'object') {
        code = codeOrObj.text;
    } else {
        code = codeOrObj;
    }

    // HTMLエスケープして表示
    const escapedCode = escapeHtml(code);
    return `<pre><div class='code-actions'>
                <button class='action-btn' onclick='postAction(CMD_INSERT, this)'>Insert</button>
                <button class='action-btn' onclick='postAction(CMD_REPLACE, this)'>Show Diff</button>
                <button class='action-btn' onclick='postAction(CMD_APPLY, this)'>Apply</button>
                <button class='action-btn' onclick='createFile(this)'>New File</button>
                <button class='action-btn' onclick='copyCode(this)'>Copy</button>
            </div><code>${escapedCode}</code></pre>`;
};

marked.setOptions({
    renderer: renderer,
    gfm: true,
    breaks: true,
    headerIds: false,
    mangle: false
});

/**
 * MarkdownテキストをHTMLに変換する
 */
function formatResponse(text) {
    if (!text) return "";
    
    try {
        return marked.parse(text);
    } catch (e) {
        console.error("Marked parse error:", e);
        // パースエラー時は単純なエスケープと改行変換で表示
        return escapeHtml(text).replace(/\n/g, '<br>');
    }
}

/**
 * HTMLエスケープ処理
 */
function escapeHtml(text) {
    if (!text) return text;
    return text.replace(/&/g, '&').replace(/</g, '<').replace(/>/g, '>').replace(/"/g, '"').replace(/'/g, '&#039;');
}

/**
 * 「New File」ボタン押下時の処理
 * ファイル名を入力させ、新規ファイル作成リクエストを送信します。
 */
function createFile(btn) {
    const code = getCodeFromBtn(btn);
    if (code) {
        const defaultName = 'NewFile_' + Date.now() + '.cs';
        let fileName = null;
        try {
            // キャンセル時は null が返る
            fileName = prompt('Filename:', defaultName);
        } catch (e) { }

        // キャンセルされた場合(null)は何もしない
        if (fileName) {
            window.chrome.webview.postMessage(CMD_NEWFILE + fileName + CMD_SEPARATOR + code);
        }
    }
}

/**
 * クリップボードコピーの共通処理
 * WebView2の制限回避のため、C#側にコピー処理を委譲します。
 */
function sendCopyToHost(text, btn) {
    if (!text) return;
    // C#へ送信
    window.chrome.webview.postMessage(CMD_COPY + text);
    
    // UIフィードバック
    const originalText = btn.innerText;
    btn.innerText = '✔'; // チェックマークに変更
    setTimeout(() => btn.innerText = originalText, 2000);
}

/**
 * コードブロックの「Copy」ボタン処理
 */
function copyCode(btn) {
    const code = getCodeFromBtn(btn);
    if (code) {
        sendCopyToHost(code, btn);
    }
}

/**
 * メッセージ全体のテキストコピー処理
 * ボタンなどのUI要素を除外してコピーします。
 */
function copyMessageText(btn) {
    const messageDiv = btn.parentElement.parentElement;
    // クローンして不要な要素（ボタン等）を削除してからテキスト取得
    const clone = messageDiv.cloneNode(true);
    clone.querySelectorAll('.message-actions, .code-actions, button').forEach(el => el.remove());
    
    const text = clone.innerText.trim();
    sendCopyToHost(text, btn);
}

/**
 * メッセージのMarkdownソースコピー処理
 * data-markdown属性から原文を取得します。
 */
function copyMessageMarkdown(btn) {
    const messageDiv = btn.parentElement.parentElement;
    const raw = messageDiv.getAttribute('data-markdown');
    if (raw) {
        const text = decodeURIComponent(raw);
        sendCopyToHost(text, btn);
    }
}

/**
 * Diff確認後に適用するためのグローバル関数
 */
window.applyDiffCode = function () {
    window.chrome.webview.postMessage(CMD_APPLY);
}

/**
 * 汎用的なアクション送信関数 (Insert, Show Diff等)
 */
window.postAction = function (prefix, btn) {
    const code = getCodeFromBtn(btn);
    if (code) window.chrome.webview.postMessage(prefix + code);
}

/**
 * ボタン要素から、所属するコードブロックの内容を取得するヘルパー
 */
function getCodeFromBtn(btn) {
    const pre = btn.parentElement.parentElement;
    const codeElem = pre.querySelector('code');
    return codeElem ? codeElem.innerText : null;
}

/**
 * 履歴データの復元処理
 * 保存されていた履歴配列を受け取り、UIを再構築します。
 */
function restoreHistory(historyArray) {
    if (!historyArray || !Array.isArray(historyArray)) return;
    if (historyArray.length === 0) return;

    history.innerHTML = '';

    historyArray.forEach(msg => {
        if (msg.Role === 'user') {
            // ユーザーメッセージもMarkdown/HTMLとしてレンダリングする（<details>タグ対応のため）
            const formatted = formatResponse(msg.Content);
            addMessage(formatted, 'user', true);
        } else if (msg.Role === 'assistant') {
            const formatted = formatResponse(msg.Content);
            // メッセージを追加し、Markdown属性とアクションバーを設定
            const div = addMessage(formatted, 'ai', true);
            div.setAttribute('data-markdown', encodeURIComponent(msg.Content));
            addMessageActions(div);
        }
    });

    history.scrollTop = history.scrollHeight;
}

/**
 * 履歴クリア処理
 */
function clearHistory() {
    if (!confirm('Are you sure you want to delete all chat history?')) {
        return;
    }

    const historyDiv = document.getElementById('chat-history');
    if (historyDiv) {
        historyDiv.innerHTML = '<div class="message ai">History cleared.</div>';
    }

    window.chrome.webview.postMessage(CMD_CLEAR);
}

// --- オートコンプリート & ファイルチップ機能 ---

let allFiles = []; // C#から受け取った全ファイルリスト
let selectedFiles = []; // 選択されたファイルのリスト
let currentSuggestionIndex = -1; // 矢印キー操作用のインデックス

const suggestionBox = document.getElementById('suggestion-box');
const inputArea = document.getElementById('prompt');

/**
 * C#側からファイルリストを受け取る関数
 * @param {string[]} files - ファイルパスのリスト
 */
function updateFileList(files) {
    allFiles = files;
    console.log("Files loaded:", allFiles.length);
}

// 入力イベントの監視（@入力での補完トリガー）
inputArea.addEventListener('input', function (e) {
    const val = this.value;
    const cursorPos = this.selectionStart;

    // カーソル直前の単語を取得
    const textBeforeCursor = val.substring(0, cursorPos);
    const lastAtPos = textBeforeCursor.lastIndexOf('@');

    if (lastAtPos !== -1) {
        // @以降のテキスト（検索クエリ）を取得
        const query = textBeforeCursor.substring(lastAtPos + 1);

        // スペースが含まれていたらキャンセル（次の単語に移ったとみなす）
        if (query.includes(' ') || query.includes('\n')) {
            hideSuggestions();
            return;
        }

        showSuggestions(query, lastAtPos);
    } else {
        hideSuggestions();
    }
});

// キーボード操作の監視
inputArea.addEventListener('keydown', function(e) {
    const suggestions = suggestionBox.querySelectorAll('.suggestion-item');
    const isSuggestionVisible = suggestionBox.style.display === 'block' && suggestions.length > 0;

    if (isSuggestionVisible) {
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            currentSuggestionIndex++;
            if (currentSuggestionIndex >= suggestions.length) currentSuggestionIndex = 0;
            updateActiveSuggestion(suggestions);
            return;
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            currentSuggestionIndex--;
            if (currentSuggestionIndex < 0) currentSuggestionIndex = suggestions.length - 1;
            updateActiveSuggestion(suggestions);
            return;
        } else if (e.key === 'Enter') {
            e.preventDefault(); // 送信・改行を防ぐ
            
            // 選択中のものがあればそれをクリック、なければ先頭をクリック
            const index = currentSuggestionIndex >= 0 ? currentSuggestionIndex : 0;
            if (index < suggestions.length) {
                suggestions[index].click();
            }
            return;
        } else if (e.key === 'Escape') {
            hideSuggestions();
            e.preventDefault();
            return;
        }
    }

    // 候補リストが出ていない場合、Enterのみで送信
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
    }
});

function updateActiveSuggestion(suggestions) {
    suggestions.forEach(el => el.classList.remove('active'));
    if (currentSuggestionIndex >= 0 && currentSuggestionIndex < suggestions.length) {
        suggestions[currentSuggestionIndex].classList.add('active');
        // 選択項目が可視領域に入るようにスクロール
        suggestions[currentSuggestionIndex].scrollIntoView({ block: 'nearest' });
    }
}

/**
 * オートコンプリート候補の表示
 */
function showSuggestions(query, atIndex) {
    currentSuggestionIndex = -1; // リセット

    // フィルタリング（大文字小文字無視）
    const matches = allFiles.filter(f => f.toLowerCase().includes(query.toLowerCase()));

    if (matches.length === 0) {
        hideSuggestions();
        return;
    }

    suggestionBox.innerHTML = '';
    suggestionBox.style.display = 'block';

    // 全件表示
    matches.forEach(file => { 
        const div = document.createElement('div');
        div.className = 'suggestion-item';
        div.innerText = file;

        div.onclick = () => {
            selectSuggestion(file, atIndex, query.length);
        };

        suggestionBox.appendChild(div);
    });
}

/**
 * 候補選択時の処理
 */
function selectSuggestion(fileName, atIndex, queryLen) {
    // テキストエリアから @... を削除
    const val = inputArea.value;
    const before = val.substring(0, atIndex); 
    const after = val.substring(atIndex + 1 + queryLen);
    
    inputArea.value = before + after;
    
    // チップ追加
    addFileChip(fileName);

    hideSuggestions();
    inputArea.focus();
}

function hideSuggestions() {
    suggestionBox.style.display = 'none';
}

// --- チップUI機能 ---

/**
 * 選択されたファイルをチップとして表示
 */
function addFileChip(fileName) {
    if (selectedFiles.includes(fileName)) return;
    selectedFiles.push(fileName);
    
    const chip = document.createElement('div');
    chip.className = 'file-chip';
    chip.setAttribute('data-file', fileName);
    
    // 簡易アイコンとファイル名、削除ボタン
    chip.innerHTML = `<span>📄 ${fileName}</span><span class="remove-btn" onclick="removeFileChip('${fileName}')">×</span>`;
    
    document.getElementById('file-chips').appendChild(chip);
}

/**
 * チップの削除処理（グローバル公開）
 */
window.removeFileChip = function(fileName) {
    selectedFiles = selectedFiles.filter(f => f !== fileName);
    const chip = document.querySelector(`.file-chip[data-file="${fileName}"]`);
    if (chip) chip.remove();
}

function clearFileChips() {
    selectedFiles = [];
    document.getElementById('file-chips').innerHTML = '';
}

// --- 入力エリアのリサイズ機能 ---
const resizeHandle = document.getElementById('resize-handle');
const textarea = document.getElementById('prompt');

if (resizeHandle) {
    resizeHandle.addEventListener('mousedown', initResize);
}

function initResize(e) {
    window.addEventListener('mousemove', resize);
    window.addEventListener('mouseup', stopResize);
    document.body.style.userSelect = 'none'; // ドラッグ中のテキスト選択防止
}

function resize(e) {
    // 画面下端からの距離を計算してtextareaの高さを設定
    // 40pxはパディングやマージンの概算値
    const newHeight = window.innerHeight - e.clientY - 40; 
    
    if (newHeight > 50 && newHeight < 600) {
        textarea.style.height = newHeight + 'px';
    }
}

function stopResize() {
    window.removeEventListener('mousemove', resize);
    window.removeEventListener('mouseup', stopResize);
    document.body.style.userSelect = '';
}

/**
 * C#側から呼び出され、直近のユーザーメッセージの内容を更新する関数
 * ファイル展開後の内容（<details>タグ付き）を反映させるために使用します。
 * @param {string} content - 更新後のメッセージ内容（Markdown）
 */
window.updateLastUserMessage = function(content) {
    const messages = history.getElementsByClassName('message user');
    if (messages.length > 0) {
        const lastMsg = messages[messages.length - 1];
        lastMsg.innerHTML = formatResponse(content);
        // コピー機能用に原文データも更新
        lastMsg.setAttribute('data-markdown', encodeURIComponent(content));
    }
}
