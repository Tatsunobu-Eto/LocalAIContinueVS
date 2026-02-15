/**
 * ChatWindow.UI.js
 * 
 * このファイルはユーザーインターフェース（UI）の操作とイベントハンドリングを担当します。
 * 入力欄の制御、ボタン操作、画面切り替え（設定画面⇔チャット画面）、
 * リサイズ処理、および生成ステータスの表示管理を行います。
 */

// --- DOM要素の参照 ---
/** チャット履歴表示エリア */
const history = document.getElementById('chat-history');
/** ユーザー入力テキストエリア */
const input = document.getElementById('prompt');
/** 送信ボタン */
const sendBtn = document.getElementById('send-btn');
/** 生成停止ボタン */
const stopBtn = document.getElementById('stop-btn');
/** ストリーミング状態（文字数・経過時間）表示エリア */
const statusDiv = document.getElementById('stream-status');
/** 入力欄リサイズ用ハンドル */
const resizeHandle = document.getElementById('resize-handle');
/** 入力欄（リサイズ対象） */
const textarea = document.getElementById('prompt');

/**
 * プロバイダー選択変更時に、デフォルトポート番号を自動設定する関数。
 * LM Studio (1234) と Ollama (11434) の切り替えをサポートします。
 */
function updateDefaultPort() {
    const provider = document.getElementById('config-provider').value;
    const urlInput = document.getElementById('config-url');
    
    if (provider === 'lmstudio') {
        // Ollamaポートが含まれていればLM Studioポートへ置換
        if (urlInput.value.includes('11434')) urlInput.value = 'http://localhost:1234';
    } else {
        // LM Studioポートが含まれていればOllamaポートへ置換
        if (urlInput.value.includes('1234')) urlInput.value = 'http://localhost:11434';
    }
    // プロバイダー変更に合わせてモデル一覧も更新
    refreshModels();
}

/**
 * C#側にモデル一覧の取得リクエストを送信する関数。
 * サーバーURLとプロバイダー情報を使用します。
 */
window.refreshModels = function() {
    const provider = document.getElementById('config-provider').value;
    const url = document.getElementById('config-url').value;
    const btn = document.querySelector('button[title="Refresh Models"]');
    
    // 連打防止のためボタンを一時無効化
    if (btn) { btn.disabled = true; btn.innerText = '...'; }

    if (provider && url) {
        // モデル取得コマンド送信
        window.chrome.webview.postMessage(CMD_GETMODELS + provider + CMD_SEPARATOR + url);
    } else {
        // URL未入力時はボタン復帰
        if(btn) { btn.disabled = false; btn.innerText = '↻'; }
    }
}

/**
 * C#側からモデル一覧取得完了時に呼び出されるコールバック関数。
 * 取得したモデルリストをセレクトボックスに反映します。
 * 
 * @param {string[]} models - 取得されたモデル名のリスト
 */
window.onModelsFetched = function(models) {
    const select = document.getElementById('config-model');
    const currentVal = select.value;
    const btn = document.querySelector('button[title="Refresh Models"]');
    
    // ボタン復帰
    if (btn) { btn.disabled = false; btn.innerText = '↻'; }

    // 選択肢をリセット
    select.innerHTML = '';
    
    if (!models || models.length === 0) {
        const opt = document.createElement('option');
        opt.text = "No models found";
        select.add(opt);
        
        // 既存の入力値を保持（手入力値などの保護）
        if(currentVal && currentVal !== "No models found") {
             const keepOpt = document.createElement('option');
             keepOpt.value = currentVal;
             keepOpt.text = currentVal + " (Current)";
             select.add(keepOpt);
             select.value = currentVal;
        }
        return;
    }

    // モデルリストを追加
    models.forEach(m => {
        const opt = document.createElement('option');
        opt.value = m; opt.text = m; select.add(opt);
    });

    // 以前の選択を維持、または先頭を選択
    if (models.includes(currentVal)) select.value = currentVal;
    else if (models.length > 0) select.selectedIndex = 0;
}

// URL入力欄からフォーカスが外れたタイミングでモデル更新を試みる
document.getElementById('config-url').addEventListener('blur', refreshModels);

/**
 * 「Connect & Start」ボタン押下時の処理。
 * 入力値を検証し、C#側へ接続コマンドを送信します。
 */
function tryConnect() {
    const provider = document.getElementById('config-provider').value;
    const url = document.getElementById('config-url').value;
    const model = document.getElementById('config-model').value;
    const systemPrompt = document.getElementById('config-system-prompt').value;
    const btn = document.getElementById('connect-btn');

    if (!url || !model) { 
        document.getElementById('error-msg').innerText = 'Please enter URL and Model.'; 
        return; 
    }

    // UI更新と送信
    document.getElementById('error-msg').innerText = '';
    btn.disabled = true; btn.innerText = 'Connecting...';
    
    window.chrome.webview.postMessage(CMD_CONNECT + provider + CMD_SEPARATOR + url + CMD_SEPARATOR + model + CMD_SEPARATOR + systemPrompt);
}

/**
 * チャット画面から設定画面に戻る処理。
 */
function returnToSetup() {
    document.getElementById('chat-screen').style.display = 'none';
    document.getElementById('setup-screen').style.display = 'flex';
    
    // UI状態のリセット
    const btn = document.getElementById('connect-btn');
    btn.disabled = false; btn.innerText = 'Update Connection';
    document.getElementById('error-msg').innerText = '';
}

/**
 * C#側から接続結果が返ってきた時に呼び出されるコールバック関数。
 * 成功時はチャット画面へ遷移、失敗時はエラーを表示します。
 * 
 * @param {boolean} success - 接続成功フラグ
 * @param {string} modelName - 接続したモデル名
 * @param {string} errorMessage - エラー時のメッセージ
 */
function onConnectionResult(success, modelName, errorMessage) {
    const btn = document.getElementById('connect-btn');
    if (success) {
        // 成功: チャット画面表示
        currentModel = modelName;
        document.getElementById('display-model-name').innerText = modelName;
        document.getElementById('setup-screen').style.display = 'none';
        document.getElementById('chat-screen').style.display = 'flex';
        btn.disabled = false; btn.innerText = 'Connect & Start';
    } else {
        // 失敗: エラー表示
        document.getElementById('error-msg').innerText = errorMessage || 'Connection failed. Check Server.';
        btn.disabled = false; btn.innerText = 'Connect & Start';
    }
}

/**
 * 生成中かどうかに応じてUIの入力制御を行います。
 * @param {boolean} isGenerating - 生成中ならtrue
 */
function setUiState(isGenerating) {
    if (isGenerating) {
        // 入力不可、停止ボタン表示
        input.disabled = true; 
        sendBtn.style.display = 'none'; 
        stopBtn.style.display = 'block';
    } else {
        // 入力可、送信ボタン表示
        input.disabled = false; 
        sendBtn.disabled = false; 
        sendBtn.style.display = 'block'; 
        stopBtn.style.display = 'none'; 
        input.focus();
    }
}

/**
 * メッセージ送信処理。
 * 入力テキストと選択ファイル（@filename）を結合して送信します。
 */
function sendMessage() {
    const text = input.value.trim();
    // テキストもファイル選択もない、または生成中の場合は何もしない
    if ((!text && selectedFiles.length === 0) || isStreaming) return;

    let displayText = text;
    // ファイルのみ送信の場合の表示用テキスト
    if (!text && selectedFiles.length > 0) displayText = "(Context only)";
    
    // ユーザーメッセージをUIに追加（ファイル内容はここでは展開せず、後でC#から更新される）
    addMessage(displayText, 'user', false);

    input.value = ''; 
    setUiState(true);
    
    let payloadText = text;
    // ファイルチップがある場合、プロンプト先頭にファイル参照を付与
    if (selectedFiles.length > 0) {
        const fileContext = selectedFiles.map(f => '@' + f).join(' ');
        payloadText = fileContext + '\n' + text;
    }

    // 送信後はチップをクリア
    clearFileChips();
    
    // C#側に送信
    window.chrome.webview.postMessage(currentModel + CMD_SEPARATOR + payloadText);
}

/**
 * 生成キャンセル処理。
 * 停止ボタン押下時に呼び出されます。
 */
function cancelGeneration() {
    if (isStreaming) {
        window.chrome.webview.postMessage(CMD_CANCEL);
        statusDiv.innerText = 'Cancelling...';
    }
}

/**
 * 生成完了時の共通処理（状態リセット、ステータス表示など）。
 * @param {string} statusMsg - 完了ステータスメッセージ（"Done", "Cancelled" など）
 */
function finishGeneration(statusMsg) {
    isStreaming = false;
    streamingMessageDiv = null;
    
    // 生成時間と文字数を表示
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    statusDiv.innerText = `${statusMsg}. (${charCount} chars in ${elapsed}s)`;
    
    // 3秒後にステータス非表示
    setTimeout(() => { if (!isStreaming) statusDiv.style.display = 'none'; }, 3000);
    
    setUiState(false);
    history.scrollTop = history.scrollHeight;
}

/**
 * 生成中のステータス（経過時間、文字数）をリアルタイム更新します。
 */
function updateStatus() {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    statusDiv.innerText = `Generating... | ${charCount} chars | ${elapsed}s elapsed`;
}

// --- 入力エリアのリサイズ機能 ---

if (resizeHandle) { 
    resizeHandle.addEventListener('mousedown', initResize); 
}

function initResize(e) { 
    window.addEventListener('mousemove', resize); 
    window.addEventListener('mouseup', stopResize); 
    document.body.style.userSelect = 'none'; // ドラッグ中の選択防止
}

function resize(e) { 
    // 画面下端からのマウス位置で高さを計算
    const newHeight = window.innerHeight - e.clientY - 40; 
    // 最小/最大高さの制限
    if (newHeight > 50 && newHeight < 600) { 
        textarea.style.height = newHeight + 'px'; 
    } 
}

function stopResize() { 
    window.removeEventListener('mousemove', resize); 
    window.removeEventListener('mouseup', stopResize); 
    document.body.style.userSelect = ''; 
}
