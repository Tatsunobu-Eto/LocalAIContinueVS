using EnvDTE;
using EnvDTE80;
using LocalAIContinueVS.Helpers;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Threading;
using Microsoft.Web.WebView2.Core;
using Newtonsoft.Json;
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Task = System.Threading.Tasks.Task;

namespace LocalAIContinueVS
{
    /// <summary>
    /// チャットウィンドウの UI ロジックを管理するクラスです。
    /// WebView2 をホストし、VS エディタと LLM クライアント間の通信を仲介します。
    /// </summary>
    public partial class ChatWindowControl : UserControl
    {
        /// <summary>LLMサーバー（Ollama/LM Studio）との通信を行うクライアントインスタンス</summary>
        private LlmClient _client;
        
        /// <summary>Visual Studio のオートメーションオブジェクト。エディタ操作やソリューション情報の取得に使用します。</summary>
        private DTE2 _dte;
        
        /// <summary>選択変更イベントを監視するためのオブジェクト（ガベージコレクション対策としてフィールド保持）</summary>
        private EnvDTE.SelectionEvents _selectionEvents;
        
        /// <summary>現在選択されているLLMプロバイダーの種類（初期値: LM Studio）</summary>
        private LlmProvider _currentProvider = LlmProvider.LmStudio;
        
        /// <summary>AI応答生成を中断するためのキャンセルトークンソース</summary>
        private CancellationTokenSource _generationCts;
        
        /// <summary>チャットの会話履歴をメモリ上で保持するリスト</summary>
        private List<ChatMessage> _chatHistory = new List<ChatMessage>();
        
        // ヘルパーインスタンス
        /// <summary>プロジェクトファイルの検索やコンテキスト解決を行うマネージャー</summary>
        private ProjectContextManager _projectManager;
        
        /// <summary>チャット履歴の永続化（保存・読み込み）を行うマネージャー</summary>
        private ChatHistoryManager _historyManager;

        /// <summary>
        /// ChatWindowControl の新しいインスタンスを初期化します。
        /// UIコンポーネントの初期化と、非同期でのWebView初期化プロセスを開始します。
        /// </summary>
        public ChatWindowControl()
        {
            InitializeComponent();
            
            // 履歴管理マネージャーの初期化
            _historyManager = new ChatHistoryManager();

            // 非同期でWebView2の初期化を開始（Fire and Forgetパターン）
#pragma warning disable VSSDK006
            ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
            {
                await InitializeWebViewAsync();
            }).FileAndForget("LocalAIContinueVS/InitializeWebView");
#pragma warning restore VSSDK006
        }

        /// <summary>
        /// WebView2 環境の構築、DTEサービスの取得、およびイベントリスナーの登録を行います。
        /// </summary>
        private async Task InitializeWebViewAsync()
        {
            try
            {
                // UIスレッドへの切り替え（VSのサービス取得やUI操作に必須）
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

                // DTEサービスの取得
                _dte = ServiceProvider.GlobalProvider.GetService(typeof(DTE)) as DTE2;
                
                // ProjectManagerの初期化と選択変更イベントの購読
                if (_dte != null)
                {
                    _projectManager = new ProjectContextManager(_dte);
                    _selectionEvents = _dte.Events.SelectionEvents;
                    // ソリューションエクスプローラーでの選択変更時にファイルリストを更新するイベント
                    _selectionEvents.OnChange += OnSelectionChanged;
                }

                // WebView2のユーザーデータフォルダを一意に設定（複数インスタンス競合防止）
                string uniqueId = Guid.NewGuid().ToString();
                string userDataFolder = Path.Combine(Path.GetTempPath(), $"LocalAIContinueVS_Temp_{uniqueId}");

                // WebView2 環境作成
                var env = await CoreWebView2Environment.CreateAsync(null, userDataFolder);
                await ChatWebView.EnsureCoreWebView2Async(env);

                // デフォルトの設定値
                string initUrl = "http://localhost:1234";
                string initModel = "llama3";
                string initSystemPrompt = "You are an expert coding assistant integrated into Visual Studio. Provide concise, correct code snippets. When asked to refactor, output only the improved code block if possible.";

                // Visual Studio のオプションページ設定があれば読み込む
                if (LocalAIContinueVSPackage.Instance != null)
                {
                    try
                    {
                        var options = (GeneralOptions)LocalAIContinueVSPackage.Instance.GetDialogPage(typeof(GeneralOptions));
                        if (!string.IsNullOrEmpty(options.BaseUrl)) initUrl = options.BaseUrl;
                        if (!string.IsNullOrEmpty(options.ChatModel)) initModel = options.ChatModel;
                        if (!string.IsNullOrEmpty(options.SystemPrompt)) initSystemPrompt = options.SystemPrompt;
                    }
                    catch { }
                }

                // イベントハンドラの登録
                ChatWebView.CoreWebView2.NavigationCompleted += CoreWebView2_NavigationCompleted;
                
                // HTMLコンテンツの生成とナビゲーション
                ChatWebView.NavigateToString(ChatUiGenerator.GetHtml(initUrl, initModel, initSystemPrompt));
                
                // JSからのメッセージ受信イベント
                ChatWebView.CoreWebView2.WebMessageReceived += CoreWebView2_WebMessageReceived;
            }
            catch (Exception ex)
            {
                MessageBox.Show($"WebView2 Init Error: {ex.Message}");
            }
        }

        /// <summary>
        /// ソリューションエクスプローラーでの選択が変更された際に呼び出されます。
        /// ファイルリストを再スキャンし、JavaScript側に送信します。
        /// </summary>
        private void OnSelectionChanged()
        {
            ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
            {
                await SendFileListToJsAsync();
            }).FileAndForget("LocalAIContinueVS/OnSelectionChanged");
        }

        /// <summary>
        /// WebView2のページロード完了時に呼び出されます。
        /// 履歴の読み込みと初期ファイルリストの送信を行います。
        /// </summary>
        private void CoreWebView2_NavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
            {
                // 過去のチャット履歴を復元
                await LoadHistoryAsync();
                // 現在のプロジェクト構造をスキャンして送信
                await SendFileListToJsAsync();
            }).FileAndForget("LocalAIContinueVS/LoadHistoryAndFiles");
        }

        /// <summary>
        /// ProjectManagerを使用してファイルリストを取得し、JavaScriptの updateFileList 関数を呼び出します。
        /// オートコンプリート機能（@filename）に使用されます。
        /// </summary>
        private async Task SendFileListToJsAsync()
        {
            if (_projectManager == null) return;

            // ProjectManager に処理を委譲してファイルリストを取得
            var fileList = await _projectManager.ScanProjectAsync();
            
            // JSON形式に変換してJSへ送信
            var json = JsonConvert.SerializeObject(fileList);
            ExecuteJs($"updateFileList({json})");
        }

        /// <summary>
        /// WebView2からのメッセージ受信イベントハンドラ。
        /// </summary>
        private void CoreWebView2_WebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string rawMsg;
            try
            {
                rawMsg = e.TryGetWebMessageAsString();
            }
            catch { return; }

            // VSの非同期コンテキストでメッセージ処理を実行
#pragma warning disable VSSDK006
            ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
            {
                await HandleWebMessageAsync(rawMsg);
            }).FileAndForget("LocalAIContinueVS/WebMessageReceived");
#pragma warning restore VSSDK006
        }

        /// <summary>
        /// JavaScriptから送信されたコマンド文字列を解析し、適切な処理に振り分けます。
        /// </summary>
        /// <param name="rawMsg">受信した生のメッセージ文字列（例: "CONNECT:ollama|||url|||model"）</param>
        private async Task HandleWebMessageAsync(string rawMsg)
        {
            try
            {
                // --- コマンド分岐処理 ---

                // 1. 生成キャンセル
                if (rawMsg == ChatCommands.Cancel)
                {
                    _generationCts?.Cancel();
                    return;
                }
                // 2. 履歴クリア
                if (rawMsg == ChatCommands.Clear)
                {
                    await ClearHistoryAsync();
                    return;
                }
                // 3. 接続処理 ("CONNECT:Provider|||Url|||Model|||SystemPrompt")
                if (rawMsg.StartsWith(ChatCommands.Connect))
                {
                    var parts = SplitPayload(rawMsg, ChatCommands.Connect);
                    if (parts.Length >= 4)
                    {
                        await CheckConnectionAsync(parts[0], parts[1], parts[2], parts[3]);
                    }
                    else if (parts.Length >= 3)
                    {
                        // 後方互換性のため、SystemPromptがない場合も対応
                        await CheckConnectionAsync(parts[0], parts[1], parts[2], null);
                    }
                }
                // 4. コード挿入 ("INSERT:Code...")
                else if (rawMsg.StartsWith(ChatCommands.Insert))
                {
                    await InsertCodeToEditorAsync(RemovePrefix(rawMsg, ChatCommands.Insert));
                }
                // 5. 差分表示 ("REPLACE:Code...") - 名称はReplaceだが機能はShow Diff
                else if (rawMsg.StartsWith(ChatCommands.Replace))
                {
                    await ShowDiffCheckAsync(RemovePrefix(rawMsg, ChatCommands.Replace));
                }
                // 6. 差分適用 ("APPLY:Code...")
                else if (rawMsg.StartsWith(ChatCommands.Apply))
                {
                    await InsertCodeToEditorAsync(RemovePrefix(rawMsg, ChatCommands.Apply));
                }
                // 7. 新規ファイル作成 ("NEWFILE:FileName|||Code")
                else if (rawMsg.StartsWith(ChatCommands.NewFile))
                {
                    var parts = SplitPayload(rawMsg, ChatCommands.NewFile);
                    if (parts.Length >= 2) await CreateNewFileAsync(parts[0], parts[1]);
                }
                // 8. モデル一覧取得 ("GETMODELS:Provider|||Url")
                else if (rawMsg.StartsWith(ChatCommands.GetModels))
                {
                    var parts = SplitPayload(rawMsg, ChatCommands.GetModels);
                    if (parts.Length >= 2) await FetchModelsAsync(parts[0], parts[1]);
                }
                // 9. クリップボードコピー ("COPY:Text")
                else if (rawMsg.StartsWith(ChatCommands.Copy))
                {
                    await CopyToClipboardAsync(RemovePrefix(rawMsg, ChatCommands.Copy));
                }
                // 10. 通常のチャットメッセージ
                else
                {
                    await HandleChatAsync(rawMsg);
                }
            }
            catch (Exception ex)
            {
                System.Diagnostics.Debug.WriteLine($"Message Handler Error: {ex.Message}");
            }
        }

        #region Logic Methods

        /// <summary>
        /// AI生成コードと現在のエディタコードの差分ウィンドウを表示します。
        /// </summary>
        /// <param name="code">比較対象のAI生成コード</param>
        private async Task ShowDiffCheckAsync(string code)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            EditorHelper.ShowDiffWindowWithConfirm(code, _dte as EnvDTE.DTE);
        }

        /// <summary>
        /// ユーザーからのチャット入力を処理し、LLMへのリクエスト送信とストリーミング応答の受信を行います。
        /// </summary>
        /// <param name="userPrompt">ユーザーの入力メッセージ（モデル名が含まれる場合は分離処理を行う）</param>
        private async Task HandleChatAsync(string userPrompt)
        {
            string modelName = "llama3";
            string prompt = userPrompt;

            // プロンプトにセパレータが含まれている場合、モデル名と本文に分割
            if (userPrompt.Contains(ChatCommands.Separator))
            {
                var parts = userPrompt.Split(new[] { ChatCommands.Separator }, 2, StringSplitOptions.None);
                modelName = parts[0];
                prompt = parts[1];
            }

            string systemPrompt = "You are an expert coding assistant integrated into Visual Studio. Provide concise, correct code snippets. When asked to refactor, output only the improved code block if possible.";
            if (LocalAIContinueVSPackage.Instance != null)
            {
                try
                {
                    var options = (GeneralOptions)LocalAIContinueVSPackage.Instance.GetDialogPage(typeof(GeneralOptions));
                    if (!string.IsNullOrEmpty(options.SystemPrompt))
                    {
                        systemPrompt = options.SystemPrompt;
                    }
                }
                catch { }
            }

            // ProjectManager を使用してコンテキスト（@ファイル名）を解決・展開
            string enrichedPrompt = prompt;
            if (_projectManager != null)
            {
                enrichedPrompt = await _projectManager.ResolveFileContextAsync(prompt);
            }

            // エディタで選択中のコードがあれば取得し、コンテキストに追加
            string selectedCode = "";
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_dte != null && _dte.ActiveDocument != null && _dte.ActiveDocument.Selection is TextSelection selection)
            {
                selectedCode = selection.Text;
            }

            // 選択コードがある場合、Markdownコードブロックとして先頭に付与
            if (!string.IsNullOrWhiteSpace(selectedCode))
            {
                enrichedPrompt = $"<details><summary>Selected Code</summary>\n\n```\n{selectedCode}\n```\n</details>\n\n{enrichedPrompt}";
            }

            // 展開後のプロンプトをJavaScript側に通知し、表示を更新（<details>タグなどを反映させるため）
            string jsContent = JsonConvert.SerializeObject(enrichedPrompt);
            ExecuteJs($"updateLastUserMessage({jsContent})");

            // 履歴に追加して保存
            _chatHistory.Add(new ChatMessage { Role = "user", Content = enrichedPrompt });
            await SaveHistoryAsync();

            // 生成用キャンセルトークンの作成
            _generationCts = new CancellationTokenSource();
            var token = _generationCts.Token;
            var aiResponseBuilder = new StringBuilder();

            // 非同期でLLM通信タスクを開始
            _ = Task.Run(async () =>
            {
                if (_client == null)
                {
                    ExecuteJs("showError('Not connected!')");
                    return;
                }

                // UIをストリーミングモードに変更
                ExecuteJs("startStream()");

                try
                {
                    // ストリーミングリクエストの実行
                    await _client.ChatStreamAsync(
                       _currentProvider,
                       modelName,
                       systemPrompt,
                       enrichedPrompt,
                       _chatHistory,
                       (chunk) =>
                       {
                           // キャンセル確認
                           if (token.IsCancellationRequested) return;
                           
                           // 受信したチャンクを蓄積
                           aiResponseBuilder.Append(chunk);
                           
                           // JavaScriptにチャンクを送信して表示更新
                           string sanitized = System.Web.HttpUtility.JavaScriptStringEncode(chunk);
                           ExecuteJs($"streamChunk('{sanitized}')");
                       }, token
                    );

                    // 正常終了時の処理
                    if (!token.IsCancellationRequested)
                    {
                        ExecuteJs("endStream()");
                        // 応答を履歴に追加
                        _chatHistory.Add(new ChatMessage { Role = "assistant", Content = aiResponseBuilder.ToString() });
                        await SaveHistoryAsync();
                    }
                    else
                    {
                        // キャンセル時の処理
                        ExecuteJs("cancelStreamUI()");
                    }
                }
                catch (Exception ex)
                {
                    // エラー処理（キャンセルか、その他エラーかを判定）
                    bool isCancelled = ex is OperationCanceledException || token.IsCancellationRequested;
                    if (isCancelled)
                    {
                        ExecuteJs("cancelStreamUI()");
                    }
                    else
                    {
                        string errMsg = System.Web.HttpUtility.JavaScriptStringEncode(ex.Message);
                        ExecuteJs($"showError('{errMsg}')");
                    }
                }
                finally
                {
                    // UIロック解除
                    ExecuteJs("setUiState(false)");
                }
            });
        }

        #region History Management
        // 以下のメソッドは ChatHistoryManager に処理を委譲しています。

        /// <summary>
        /// 現在のチャット履歴をファイルに保存します。
        /// </summary>
        private async Task SaveHistoryAsync()
        {
            if (_historyManager != null)
            {
                await _historyManager.SaveHistoryAsync(_chatHistory);
            }
        }

        /// <summary>
        /// ファイルからチャット履歴を読み込み、UIを復元します。
        /// </summary>
        private async Task LoadHistoryAsync()
        {
            if (_historyManager != null)
            {
                var history = await _historyManager.LoadHistoryAsync();
                if (history != null)
                {
                    _chatHistory = history;
                    string safeJson = JsonConvert.SerializeObject(_chatHistory);
                    ExecuteJs($"restoreHistory({safeJson})");
                }
            }
        }

        /// <summary>
        /// チャット履歴をクリアし、ファイルからも削除します。
        /// </summary>
        private async Task ClearHistoryAsync()
        {
            if (_historyManager != null)
            {
                await _historyManager.ClearHistoryAsync(_chatHistory);
            }
        }

        #endregion

        /// <summary>
        /// 指定されたLLMサーバーへの接続テストを行います。
        /// </summary>
        /// <param name="providerStr">プロバイダー名文字列 ("ollama" or "lmstudio")</param>
        /// <param name="url">接続先URL</param>
        /// <param name="model">モデル名</param>
        /// <param name="systemPrompt">システムプロンプト（nullの場合は更新しない）</param>
        private async Task CheckConnectionAsync(string providerStr, string url, string model, string systemPrompt)
        {
            try
            {
                // 接続時に最新のファイルリストも更新しておく
                await SendFileListToJsAsync();
                await TaskScheduler.Default;

                LlmProvider provider = (providerStr == "lmstudio") ? LlmProvider.LmStudio : LlmProvider.Ollama;
                
                if (!Uri.TryCreate(url, UriKind.Absolute, out Uri _)) throw new Exception("Invalid URL format.");

                var tempClient = new LlmClient(url);
                bool isConnected = await tempClient.TestConnectionAsync(provider);

                if (isConnected)
                {
                    _client = tempClient;
                    _currentProvider = provider;

                    // システムプロンプトの保存
                    if (systemPrompt != null && LocalAIContinueVSPackage.Instance != null)
                    {
                        try
                        {
                            var options = (GeneralOptions)LocalAIContinueVSPackage.Instance.GetDialogPage(typeof(GeneralOptions));
                            options.BaseUrl = url;
                            options.ChatModel = model;
                            options.SystemPrompt = systemPrompt;
                            options.SaveSettingsToStorage();
                        }
                        catch { }
                    }

                    ExecuteJs($"onConnectionResult(true, '{model}')");
                }
                else
                {
                    ExecuteJs($"onConnectionResult(false, '{model}', 'Connection timed out or refused.')");
                }
            }
            catch (Exception ex)
            {
                string safeMsg = System.Web.HttpUtility.JavaScriptStringEncode(ex.Message);
                ExecuteJs($"onConnectionResult(false, '{model}', 'Error: {safeMsg}')");
            }
        }

        /// <summary>
        /// コードをエディタの現在のカーソル位置または選択範囲に挿入し、フォーマットします。
        /// </summary>
        /// <param name="code">挿入するコード文字列</param>
        private async Task InsertCodeToEditorAsync(string code)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            EditorHelper.FastReplaceSelection(code);
            if (_dte != null)
            {
                try
                {
                    _dte.ActiveDocument.Activate();
                    // ドキュメント全体または選択範囲のフォーマットを試行
                    _dte.ExecuteCommand("Edit.FormatDocument");
                }
                catch
                {
                    try { _dte.ExecuteCommand("Edit.FormatSelection"); } catch { }
                }
            }
        }

        /// <summary>
        /// 新しいファイルを作成し、コードを書き込んでプロジェクトに追加します。
        /// </summary>
        /// <param name="fileName">作成するファイル名</param>
        /// <param name="code">ファイルの内容</param>
        private async Task CreateNewFileAsync(string fileName, string code)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            try
            {
                var projects = _dte != null ? _dte.ActiveSolutionProjects as Array : null;
                if (projects == null || projects.Length == 0)
                {
                    MessageBox.Show("Project not found. Please select a project in Solution Explorer.");
                    return;
                }

                var activeProject = projects.GetValue(0) as Project;
                if (activeProject == null)
                {
                    MessageBox.Show("Project not found.");
                    return;
                }

                // プロジェクトルートパスの取得
                string projectPath = Path.GetDirectoryName(activeProject.FullName);
                string fullPath = Path.Combine(projectPath, fileName);

                // ファイル書き込み
                File.WriteAllText(fullPath, code);
                
                // プロジェクトに追加
                activeProject.ProjectItems.AddFromFile(fullPath);
                
                // ファイルを開く
                var window = _dte.ItemOperations.OpenFile(fullPath);

                if (window != null)
                {
                    try
                    {
                        window.Activate();
                        _dte.ExecuteCommand("Edit.FormatDocument");
                    }
                    catch { }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("Error creating file: " + ex.Message);
            }
        }

        /// <summary>
        /// 指定されたサーバーから利用可能なモデル一覧を取得し、JSに送信します。
        /// </summary>
        private async Task FetchModelsAsync(string providerStr, string url)
        {
            try
            {
                LlmProvider provider = (providerStr == "lmstudio") ? LlmProvider.LmStudio : LlmProvider.Ollama;
                
                if (!Uri.TryCreate(url, UriKind.Absolute, out Uri _))
                {
                    ExecuteJs($"onModelsFetched([])");
                    return;
                }

                var tempClient = new LlmClient(url);
                var models = await tempClient.GetModelsAsync(provider);
                
                var json = JsonConvert.SerializeObject(models);
                ExecuteJs($"onModelsFetched({json})");
            }
            catch 
            {
                ExecuteJs($"onModelsFetched([])");
            }
        }

        /// <summary>
        /// テキストをシステムクリップボードにコピーします。
        /// WebView2内でのコピー制限を回避するためにC#側で処理します。
        /// </summary>
        private async Task CopyToClipboardAsync(string text)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            try
            {
                if (!string.IsNullOrEmpty(text))
                {
                    Clipboard.SetDataObject(text, true);
                }
            }
            catch (Exception ex)
            {
                System.Diagnostics.Debug.WriteLine($"Clipboard Error: {ex.Message}");
            }
        }

        #endregion

        #region Helpers

        /// <summary>
        /// WebView2上でJavaScriptを実行します。
        /// </summary>
        private void ExecuteJs(string script)
        {
#pragma warning disable VSSDK006
            ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

                if (ChatWebView != null && ChatWebView.CoreWebView2 != null)
                {
                    await ChatWebView.CoreWebView2.ExecuteScriptAsync(script);
                }
            }).FileAndForget("LocalAIContinueVS/ExecuteJs");
#pragma warning restore VSSDK006
        }

        /// <summary>
        /// メッセージからコマンドプレフィックスを除去した本文を取得します。
        /// </summary>
        private static string RemovePrefix(string msg, string prefix)
        {
            return msg.Substring(prefix.Length);
        }

        /// <summary>
        /// メッセージをセパレータで分割し、パラメータ配列として取得します。
        /// </summary>
        private static string[] SplitPayload(string msg, string prefix)
        {
            return RemovePrefix(msg, prefix)
                .Split(new[] { ChatCommands.Separator }, StringSplitOptions.None);
        }

        #endregion
    }

    /// <summary>
    /// JavaScriptとの通信に使用するコマンド文字列定数定義
    /// </summary>
    internal static class ChatCommands
    {
        public const string Cancel = "CANCEL:";
        public const string Connect = "CONNECT:";
        public const string Insert = "INSERT:";
        public const string Replace = "REPLACE:";
        public const string Apply = "APPLY:";
        public const string NewFile = "NEWFILE:";
        public const string GetModels = "GETMODELS:";
        public const string Copy = "COPY:";
        public const string Clear = "CLEAR:";
        public const string Separator = "|||";
    }

    /// <summary>
    /// チャット画面のHTMLを生成するクラス。
    /// リソースからHTML/CSS/JSを読み込み、プレースホルダーを置換して結合します。
    /// </summary>
    internal static class ChatUiGenerator
    {
        /// <summary>
        /// 初期化パラメータ（URL、モデル名、システムプロンプト）を埋め込んだ完全なHTML文字列を生成します。
        /// </summary>
        public static string GetHtml(string initUrl, string initModel, string initSystemPrompt)
        {
            var assembly = Assembly.GetExecutingAssembly();
            string resourceNamespace = "LocalAIContinueVS.Resources";

            string html = ReadResource(assembly, $"{resourceNamespace}.ChatWindow.html");
            string css = ReadResource(assembly, $"{resourceNamespace}.ChatWindow.css");
            
            // 分割されたJSファイルを順番に読み込んで結合
            var jsBuilder = new StringBuilder();
            jsBuilder.AppendLine(ReadResource(assembly, $"{resourceNamespace}.ChatWindow.Core.js"));
            jsBuilder.AppendLine(ReadResource(assembly, $"{resourceNamespace}.ChatWindow.UI.js"));
            jsBuilder.AppendLine(ReadResource(assembly, $"{resourceNamespace}.ChatWindow.View.js"));
            jsBuilder.AppendLine(ReadResource(assembly, $"{resourceNamespace}.ChatWindow.Suggestion.js"));
            string js = jsBuilder.ToString();

            string markedJs = ReadResource(assembly, $"{resourceNamespace}.marked.min.js");

            // プレースホルダーの置換
            html = html.Replace("__CSS_CONTENT__", css);
            html = html.Replace("__JS_CONTENT__", js);
            html = html.Replace("__MARKED_JS__", markedJs);

            html = html.Replace("__INIT_URL__", initUrl);
            html = html.Replace("__INIT_MODEL__", initModel);
            // JS文字列として安全に埋め込むためにエスケープ処理が必要だが、
            // 簡易的にHTMLエンコードしてtextareaに埋め込む形を想定
            html = html.Replace("__INIT_SYSTEM_PROMPT__", System.Web.HttpUtility.HtmlEncode(initSystemPrompt));

            // コマンド定数の埋め込み
            html = html.Replace("__CMD_CONNECT__", ChatCommands.Connect);
            html = html.Replace("__CMD_CANCEL__", ChatCommands.Cancel);
            html = html.Replace("__CMD_INSERT__", ChatCommands.Insert);
            html = html.Replace("__CMD_REPLACE__", ChatCommands.Replace);
            html = html.Replace("__CMD_APPLY__", ChatCommands.Apply);
            html = html.Replace("__CMD_NEWFILE__", ChatCommands.NewFile);
            html = html.Replace("__CMD_GETMODELS__", ChatCommands.GetModels);
            html = html.Replace("__CMD_COPY__", ChatCommands.Copy);
            html = html.Replace("__CMD_SEPARATOR__", ChatCommands.Separator);
            html = html.Replace("__CMD_CLEAR__", ChatCommands.Clear);

            return html;
        }

        /// <summary>
        /// 埋め込みリソースからテキストデータを読み込みます。
        /// </summary>
        private static string ReadResource(Assembly assembly, string resourceName)
        {
            using (Stream stream = assembly.GetManifestResourceStream(resourceName))
            {
                if (stream == null) return "";
                using (StreamReader reader = new StreamReader(stream)) return reader.ReadToEnd();
            }
        }
    }
}
