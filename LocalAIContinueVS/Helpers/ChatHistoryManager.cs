using Newtonsoft.Json;
using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;

namespace LocalAIContinueVS.Helpers
{
    /// <summary>
    /// チャット履歴の永続化（保存・読み込み・消去）を担当するクラスです。
    /// </summary>
    public class ChatHistoryManager
    {
        private readonly string _historyFilePath;

        /// <summary>
        /// コンストラクタ。履歴ファイルの保存パスを初期化します。
        /// </summary>
        public ChatHistoryManager()
        {
            _historyFilePath = Path.Combine(Path.GetTempPath(), "LocalAIContinueVS_History.json");
        }

        /// <summary>
        /// 指定されたチャット履歴リストをJSONファイルに保存します。
        /// </summary>
        /// <param name="history">保存するチャットメッセージのリスト</param>
        public async Task SaveHistoryAsync(List<ChatMessage> history)
        {
            try
            {
                // リストのコピーを作成して保存（スレッドセーフティのため）
                var historyToSave = new List<ChatMessage>(history);
                await Task.Run(() =>
                {
                    string json = JsonConvert.SerializeObject(historyToSave);
                    File.WriteAllText(_historyFilePath, json);
                });
            }
            catch (Exception ex)
            {
                System.Diagnostics.Debug.WriteLine($"Failed to save history: {ex.Message}");
            }
        }

        /// <summary>
        /// 履歴ファイルからチャットメッセージを読み込みます。
        /// </summary>
        /// <returns>読み込まれたチャットメッセージのリスト。ファイルが存在しない場合は空のリストを返します。</returns>
        public async Task<List<ChatMessage>> LoadHistoryAsync()
        {
            try
            {
                if (File.Exists(_historyFilePath))
                {
                    string json = "";
                    await Task.Run(() =>
                    {
                        json = File.ReadAllText(_historyFilePath);
                    });
                    return JsonConvert.DeserializeObject<List<ChatMessage>>(json) ?? new List<ChatMessage>();
                }
            }
            catch (Exception ex)
            {
                System.Diagnostics.Debug.WriteLine($"Failed to load history: {ex.Message}");
            }
            return new List<ChatMessage>();
        }

        /// <summary>
        /// 履歴ファイルを削除し、メモリ上の履歴もクリアします。
        /// </summary>
        /// <param name="history">クリア対象のリスト</param>
        public async Task ClearHistoryAsync(List<ChatMessage> history)
        {
            history.Clear();
            await SaveHistoryAsync(history);
        }
    }
}
