/**
 * ChatWindow.View.js
 * 
 * このファイルはメッセージの表示（レンダリング）とMarkdown処理を担当します。
 * チャットバブルの生成、ストリーミング中の更新、MarkdownのHTML変換、
 * およびコードブロック内のアクション（挿入、コピー等）の生成を行います。
 */

/**
 * ストリーミング受信開始時のUI初期化処理。
 * 新しいAIメッセージバブルを作成し、ストリーミング状態を有効にします。
 */
function startStream() {
    isStreaming = true; 
    fullStreamingContent = ''; 
    charCount = 0; 
    startTime = Date.now();
    
    // AIメッセージ用コンテナ作成
    const div = document.createElement('div');
    div.className = 'message ai';
    history.appendChild(div);
    
    // ストリーミング出力先として保持
    streamingMessageDiv = div;
    
    statusDiv.style.display = 'block';
    updateStatus();
}

/**
 * ストリーミングで受信したテキストチャンクを表示に反映します。
 * Markdownのレンダリングも行いますが、コードブロックが閉じられていない場合の表示崩れを防ぐ補正を含みます。
 * 
 * @param {string} text - 受信したテキストチャンク
 */
function streamChunk(text) {
    if (!streamingMessageDiv) return;
    
    fullStreamingContent += text;
    charCount += text.length;
    
    let renderText = fullStreamingContent;
    // コードブロック（```）の数が奇数の場合、一時的に閉じるタグを付与してレンダリングを正常化
    const backtickCount = (renderText.match(/```/g) || []).length;
    if (backtickCount % 2 !== 0) renderText += '\n```';
    
    streamingMessageDiv.innerHTML = formatResponse(renderText);
    history.scrollTop = history.scrollHeight;
    updateStatus();
}

/**
 * ストリーミング完了時の処理。
 * 最終的なコンテンツをレンダリングし、アクションボタンを追加します。
 */
function endStream() {
    if (!streamingMessageDiv) return;
    
    // 最終レンダリング
    streamingMessageDiv.innerHTML = formatResponse(fullStreamingContent);
    // コピー機能用に生のMarkdownを保持
    streamingMessageDiv.setAttribute('data-markdown', encodeURIComponent(fullStreamingContent));
    
    // メッセージ下部のアクションバー（コピーボタン等）追加
    addMessageActions(streamingMessageDiv);
    
    finishGeneration('Done');
}

/**
 * メッセージ下部にアクションボタン（Text Copy, Markdown Copy）を追加します。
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
 * 生成がキャンセルされた場合のUI表示更新。
 */
function cancelStreamUI() {
    if (streamingMessageDiv) streamingMessageDiv.innerHTML = formatResponse(fullStreamingContent + ' [Cancelled]');
    finishGeneration('Generation Stopped');
}

/**
 * エラー発生時のメッセージ表示。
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
 * メッセージバブルを作成して履歴に追加します。
 * @param {string} content - メッセージ内容
 * @param {string} type - 'user' または 'ai'
 * @param {boolean} isHtml - contentがHTMLの場合はtrue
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
 * コードブロックのレンダリングをカスタマイズし、操作ボタン（Insert, Diff, Apply等）を付与します。
 */
renderer.code = function(codeOrObj, language) {
    let code = (typeof codeOrObj === 'object') ? codeOrObj.text : codeOrObj;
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
 * MarkdownテキストをHTMLに変換します。エラー時はエスケープしてプレーンテキスト表示します。
 */
function formatResponse(text) {
    if (!text) return "";
    try { 
        return marked.parse(text); 
    } catch (e) {
        console.error("Marked parse error:", e); 
        return escapeHtml(text).replace(/\n/g, '<br>');
    }
}

/**
 * HTML特殊文字をエスケープします（XSS対策）。
 */
function escapeHtml(text) {
    if (!text) return text;
    return text.replace(/&/g, '&')
               .replace(/</g, '<')
               .replace(/>/g, '>')
               .replace(/"/g, '"')
               .replace(/'/g, '&#039;');
}

// --- アクションボタン用関数 ---

/**
 * 「New File」ボタン処理。ファイル名を入力してC#へ作成要求を送ります。
 */
function createFile(btn) {
    const code = getCodeFromBtn(btn);
    if (code) {
        const defaultName = 'NewFile_' + Date.now() + '.cs';
        let fileName = null;
        try { fileName = prompt('Filename:', defaultName); } catch (e) { }
        
        if (fileName) {
            window.chrome.webview.postMessage(CMD_NEWFILE + fileName + CMD_SEPARATOR + code);
        }
    }
}

/**
 * コードブロックの「Copy」ボタン処理。
 */
function copyCode(btn) {
    const code = getCodeFromBtn(btn);
    if (code) sendCopyToHost(code, btn);
}

/**
 * メッセージ全体のテキストコピー処理。ボタンなどのUI要素を除外します。
 */
function copyMessageText(btn) {
    const messageDiv = btn.parentElement.parentElement;
    const clone = messageDiv.cloneNode(true);
    // ボタン等を除去
    clone.querySelectorAll('.message-actions, .code-actions, button').forEach(el => el.remove());
    sendCopyToHost(clone.innerText.trim(), btn);
}

/**
 * メッセージのMarkdownソースコピー処理。
 */
function copyMessageMarkdown(btn) {
    const messageDiv = btn.parentElement.parentElement;
    const raw = messageDiv.getAttribute('data-markdown');
    if (raw) sendCopyToHost(decodeURIComponent(raw), btn);
}

/**
 * ボタン要素から、それが属するコードブロックの内容を取得します。
 */
function getCodeFromBtn(btn) {
    const pre = btn.parentElement.parentElement;
    const codeElem = pre.querySelector('code');
    return codeElem ? codeElem.innerText : null;
}

// --- 履歴・表示更新 ---

/**
 * C#から渡された履歴データ（JSON配列）を元に、チャット画面を復元します。
 */
function restoreHistory(historyArray) {
    if (!historyArray || !Array.isArray(historyArray) || historyArray.length === 0) return;
    
    history.innerHTML = '';
    
    historyArray.forEach(msg => {
        if (msg.Role === 'user') {
            // ユーザーメッセージもMarkdownとしてレンダリング（<details>タグ等のため）
            addMessage(formatResponse(msg.Content), 'user', true);
        } else if (msg.Role === 'assistant') {
            const div = addMessage(formatResponse(msg.Content), 'ai', true);
            div.setAttribute('data-markdown', encodeURIComponent(msg.Content));
            addMessageActions(div);
        }
    });
    
    history.scrollTop = history.scrollHeight;
}

/**
 * 履歴クリア処理。
 */
function clearHistory() {
    if (!confirm('Are you sure you want to delete all chat history?')) return;
    
    const historyDiv = document.getElementById('chat-history');
    if (historyDiv) historyDiv.innerHTML = '<div class="message ai">History cleared.</div>';
    
    window.chrome.webview.postMessage(CMD_CLEAR);
}

/**
 * 直近のユーザーメッセージの内容を更新します。
 * ファイルコンテキスト展開後の内容（<details>付き）を反映させるために使用されます。
 */
window.updateLastUserMessage = function(content) {
    const messages = history.getElementsByClassName('message user');
    if (messages.length > 0) {
        const lastMsg = messages[messages.length - 1];
        lastMsg.innerHTML = formatResponse(content);
        lastMsg.setAttribute('data-markdown', encodeURIComponent(content));
    }
}
