/**
 * ChatWindow.Core.js
 * 
 * このファイルはチャットウィンドウのコアロジックを担当します。
 * グローバル変数の定義、定数定義、およびC#側との基本的な通信機能を提供します。
 * 他のJavaScriptファイル（UI.js, View.js）からも参照される基盤となります。
 */

// --- グローバル変数 ---

/** 
 * 現在選択されているLLMモデル名 
 * 接続成功時や設定変更時に更新されます。
 */
let currentModel = '';

/** 
 * AIが現在回答を生成中（ストリーミング中）かどうかを示すフラグ 
 * trueの場合、ユーザーの新規入力はブロックされます。
 */
let isStreaming = false;

/** 
 * 現在ストリーミング表示を行っているメッセージのDOM要素（div） 
 * ストリーミング中はここにテキストが追記され、完了後にnullになります。
 */
let streamingMessageDiv = null;

/** 
 * ストリーミングで受信した全テキストコンテンツを蓄積するバッファ 
 * Markdownレンダリングやコピー機能のために使用されます。
 */
let fullStreamingContent = '';

/** 
 * 生成開始時刻（ミリ秒） 
 * パフォーマンス計測（生成速度の表示）に使用されます。
 */
let startTime = 0;

/** 
 * 生成された文字数の合計 
 * パフォーマンス計測に使用されます。
 */
let charCount = 0;

// --- コマンド定数 ---
// C#側の ChatCommands クラスと同期している必要があります。
// ビルド時に ChatUiGenerator によって実際の値（文字列）に置換されるプレースホルダーです。

/** 接続コマンド */
const CMD_CONNECT = "__CMD_CONNECT__";
/** 生成キャンセルコマンド */
const CMD_CANCEL = "__CMD_CANCEL__";
/** コード挿入コマンド */
const CMD_INSERT = "__CMD_INSERT__";
/** 差分表示コマンド（Show Diff） */
const CMD_REPLACE = "__CMD_REPLACE__";
/** 差分適用コマンド */
const CMD_APPLY = "__CMD_APPLY__";
/** 新規ファイル作成コマンド */
const CMD_NEWFILE = "__CMD_NEWFILE__";
/** モデル一覧取得コマンド */
const CMD_GETMODELS = "__CMD_GETMODELS__";
/** クリップボードコピーコマンド */
const CMD_COPY = "__CMD_COPY__";
/** パラメータ区切り文字（通常は "|||"） */
const CMD_SEPARATOR = "__CMD_SEPARATOR__";
/** 履歴クリアコマンド */
const CMD_CLEAR = "__CMD_CLEAR__";

/**
 * 差分確認画面で「Apply」が選択された場合に呼び出されるグローバル関数。
 * C#側に適用コマンドを送信します。
 */
window.applyDiffCode = function () {
    window.chrome.webview.postMessage(CMD_APPLY);
}

/**
 * コードブロック内のボタンアクション（Insert, Show Diffなど）を処理する汎用関数。
 * ボタンに関連付けられたコード内容を取得し、指定されたコマンドプレフィックスと共にC#へ送信します。
 * 
 * @param {string} prefix - 送信するコマンドプレフィックス（例: CMD_INSERT）
 * @param {HTMLElement} btn - クリックされたボタン要素
 */
window.postAction = function (prefix, btn) {
    // ボタンの親要素からコードブロック内のテキストを取得
    const code = getCodeFromBtn(btn);
    if (code) {
        // C#側へメッセージ送信
        window.chrome.webview.postMessage(prefix + code);
    }
}

/**
 * テキストをクリップボードにコピーするための関数。
 * WebView2のセキュリティ制限により、直接クリップボード操作ができない場合があるため、
 * C#側にテキストを送信してコピー処理を委譲します。
 * 
 * @param {string} text - コピーするテキスト内容
 * @param {HTMLElement} btn - クリックされたボタン要素（UIフィードバック用）
 */
function sendCopyToHost(text, btn) {
    if (!text) return;
    
    // C#へコピー要求を送信
    window.chrome.webview.postMessage(CMD_COPY + text);
    
    // ユーザーへのフィードバック（ボタンのテキストを一時的に変更）
    const originalText = btn.innerText;
    btn.innerText = '✔';
    setTimeout(() => btn.innerText = originalText, 2000);
}
