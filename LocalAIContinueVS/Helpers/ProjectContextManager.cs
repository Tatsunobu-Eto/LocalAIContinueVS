using EnvDTE;
using EnvDTE80;
using Microsoft.VisualStudio.Shell;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;

namespace LocalAIContinueVS.Helpers
{
    /// <summary>
    /// プロジェクトファイルの検索やコンテキスト解決を行うマネージャークラスです。
    /// Visual Studioのソリューション構造を探索し、チャット用のファイルリスト生成や
    /// プロンプト内のファイル参照(@ファイル名)の解決を行います。
    /// </summary>
    public class ProjectContextManager
    {
        // Visual Studioの自動化オブジェクト（IDE操作用）
        private readonly DTE2 _dte;

        // 除外対象のフォルダ名（ビルド生成物や管理フォルダなど、AIに読ませる必要がないもの）
        private static readonly HashSet<string> _ignoredFolders = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "bin", "obj", ".git", ".vs", "node_modules", "packages", "dist", "build", "Properties"
        };

        // 除外対象の拡張子（バイナリ、画像、圧縮ファイルなど、テキストとして解析できないもの）
        private static readonly HashSet<string> _ignoredExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".exe", ".dll", ".pdb", ".bin", ".obj", ".lib", ".so", ".dylib",
            ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".svg", ".tiff", ".webp",
            ".zip", ".rar", ".7z", ".tar", ".gz",
            ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
            ".suo", ".user", ".vssscc", ".vspscc", ".cache", ".sqlite", ".db"
        };

        /// <summary>
        /// コンストラクタ。DTEインスタンスを受け取ります。
        /// </summary>
        /// <param name="dte">Visual Studio Automation Object (IDEの操作インスタンス)</param>
        public ProjectContextManager(DTE2 dte)
        {
            _dte = dte;
        }

        /// <summary>
        /// 現在のソリューションまたは選択範囲から有効なファイルのリストを取得します。
        /// ソリューションエクスプローラーで特定の項目が選択されている場合はその配下のみ、
        /// 何も選択されていない場合はソリューション全体をスキャンします。
        /// </summary>
        /// <returns>重複を除去しソートされたファイル名のリスト</returns>
        public async Task<List<string>> ScanProjectAsync()
        {
            // UIスレッドへ切り替え（DTEオブジェクトへのアクセスはメインスレッドで行う必要があるため）
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var fileList = new List<string>();

            if (_dte == null) return fileList;

            bool hasSelection = false;

            // 1. ソリューションエクスプローラーでの選択状態を確認
            // ユーザーが特定のプロジェクトやフォルダを選択している場合、その範囲のみを対象とする
            if (_dte.SelectedItems != null && _dte.SelectedItems.Count > 0)
            {
                foreach (SelectedItem selectedItem in _dte.SelectedItems)
                {
                    // プロジェクト自体が選択されている場合
                    if (selectedItem.Project != null)
                    {
                        ScanProjectItems(selectedItem.Project.ProjectItems, fileList, selectedItem.Project.Name);
                        hasSelection = true;
                    }
                    // プロジェクト内のファイルやフォルダが選択されている場合
                    else if (selectedItem.ProjectItem != null)
                    {
                        var item = selectedItem.ProjectItem;
                        // フォルダの場合のみ、その中身を再帰的にスキャンする
                        if (IsFolder(item))
                        {
                            ScanProjectItems(item.ProjectItems, fileList, "");
                            hasSelection = true;
                        }
                    }
                }
            }

            // 2. 有効なフォルダ選択がなかった場合は、全ソリューションを対象にする
            if (!hasSelection)
            {
                if (_dte.Solution != null && _dte.Solution.Projects != null)
                {
                    // ソリューション内の全プロジェクトを巡回
                    foreach (Project project in _dte.Solution.Projects)
                    {
                        ScanProjectItems(project.ProjectItems, fileList, project.Name);
                    }
                }
            }

            // ファイル名の重複を除去し、アルファベット順にソートして返す
            return fileList.Distinct().OrderBy(f => f).ToList();
        }

        /// <summary>
        /// プロンプト内の @ファイル名 記述を検索し、該当するファイルの内容をコンテキストとして展開します。
        /// </summary>
        /// <param name="prompt">解析対象のプロンプト文字列</param>
        /// <returns>ファイル内容（Markdown形式のコードブロック）が付与された展開後のプロンプト</returns>
        public async Task<string> ResolveFileContextAsync(string prompt)
        {
            if (_dte == null) return prompt;

            // DTE操作のためUIスレッドへ切り替え
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

            // 正規表現で "@ファイル名.拡張子" のパターンを検出
            // 例: @Main.cs, @script.js, @styles/main.css など
            var regex = new System.Text.RegularExpressions.Regex(@"@([\w\d\._\-\\/]+\.[a-zA-Z0-9]+)");
            var matches = regex.Matches(prompt);

            // 該当がなければ元のプロンプトをそのまま返す
            if (matches.Count == 0) return prompt;

            StringBuilder contextBuilder = new StringBuilder();

            // 見つかった各マッチに対して処理を実行
            foreach (System.Text.RegularExpressions.Match match in matches)
            {
                string rawMatch = match.Groups[1].Value; // @を除いたファイルパス部分
                string searchFileName = Path.GetFileName(rawMatch); // パスが含まれていてもファイル名だけで検索

                ProjectItem item = null;
                try
                {
                    // VSの機能を使ってソリューション内から項目を検索
                    item = _dte.Solution.FindProjectItem(searchFileName);
                }
                catch
                {
                    // 検索失敗時や例外発生時は無視して次へ
                }

                if (item != null)
                {
                    string path = null;
                    try
                    {
                        // 物理パスの取得（FileNamesインデックスは1から始まる）
                        if (item.FileCount > 0) path = item.FileNames[1];
                    }
                    catch { }

                    // ファイルが存在する場合、内容を読み込む
                    if (!string.IsNullOrEmpty(path) && File.Exists(path))
                    {
                        string content = File.ReadAllText(path);
                        // 拡張子を取得（コードブロックのシンタックスハイライト用）
                        string ext = Path.GetExtension(path).TrimStart('.');

                        // Markdown形式でファイル内容を展開
                        // <details>タグで折りたたみ可能にし、チャット履歴が見にくくならないようにする
                        contextBuilder.AppendLine($"<details><summary>Reference: {rawMatch}</summary>\n");
                        contextBuilder.AppendLine($"```{ext}");
                        contextBuilder.AppendLine(content);
                        contextBuilder.AppendLine("```\n");
                        contextBuilder.AppendLine("</details>\n");
                    }
                }
            }

            // 展開したファイル内容の後に、元のプロンプト（質問内容）を付与
            contextBuilder.AppendLine(prompt);
            return contextBuilder.ToString();
        }

        /// <summary>
        /// 指定されたプロジェクト項目がフォルダかどうかを判定します。
        /// </summary>
        /// <param name="item">判定対象のProjectItem</param>
        /// <returns>フォルダであればtrue、そうでなければfalse</returns>
        private bool IsFolder(ProjectItem item)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            try
            {
                // Kindプロパティを確認して判定
                // 物理フォルダ、仮想フォルダ、または特定のGUIDを持つ特殊フォルダかどうか
                return (item.Kind == Constants.vsProjectItemKindPhysicalFolder ||
                        item.Kind == Constants.vsProjectItemKindVirtualFolder ||
                        item.Kind == "{6BB5F8EF-4483-11D3-8BDC-00C04F688DEC}");
            }
            catch
            {
                return false;
            }
        }

        /// <summary>
        /// プロジェクト項目を再帰的に走査し、有効なファイル名をリストに追加します。
        /// </summary>
        /// <param name="items">走査対象のProjectItemsコレクション</param>
        /// <param name="fileList">結果を格納するリスト</param>
        /// <param name="parentPath">親階層のパス（再帰時のパス構築用）</param>
        private void ScanProjectItems(ProjectItems items, List<string> fileList, string parentPath)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            if (items == null) return;

            foreach (ProjectItem item in items)
            {
                // 除外対象フォルダ（bin, objなど）はスキップ
                if (_ignoredFolders.Contains(item.Name)) continue;

                string filePath = null;
                try
                {
                    // 物理パスを取得
                    if (item.FileCount > 0) filePath = item.FileNames[1];
                }
                catch { }

                // ファイルの実体が存在する場合の処理
                if (!string.IsNullOrEmpty(filePath) && File.Exists(filePath))
                {
                    string ext = Path.GetExtension(filePath);
                    // 除外対象の拡張子（バイナリ等）でなければリストに追加
                    if (!_ignoredExtensions.Contains(ext))
                    {
                        fileList.Add(item.Name);
                    }
                }

                // サブプロジェクトがある場合（再帰）
                if (item.SubProject != null)
                {
                    ScanProjectItems(item.SubProject.ProjectItems, fileList, parentPath + "/" + item.Name);
                }
                // フォルダ内にさらに項目がある場合（再帰）
                else if (item.ProjectItems != null && item.ProjectItems.Count > 0)
                {
                    ScanProjectItems(item.ProjectItems, fileList, parentPath + "/" + item.Name);
                }
            }
        }
    }
}