# 灰柴照片工作室精修指令

一般精修保留現場光向與受光範圍。只有當次明確指定打光才模擬光線。需要本機語意模型時，先確認安裝版的模型與用途相容。工作室標記的研究版 SegFormer 僅供非商業研究或評估，其他情境可選自繪多邊形、灰階 PNG、顏色或幾何選區。

## 整合版 MCP 試調

- 先用 `list_sessions` 找分頁，以 `get_settings` 確認照片、圖層、草稿及 revision。需要明度與遮罩涵蓋率用 `inspect_photo`。這兩個工具不回傳影像。依既有影像使用授權，用 `render_preview` 或本機預覽看基底。灰柴 MCP 預覽長邊最多 1600 像素，不含 LightCraft 精修。另開的 lightcraft MCP 與灰柴分頁各自維持編輯狀態。
- `draft_edits` 傳 session、revision、plan，需要且獲准回傳圖片才加 includePreview。plan 從目前編輯開始，僅用 global、curves、hsl、layers、crop、probes。外部遮罩 PNG、深度圖檔和 auto 基底改用 CLI。已有草稿時保留它，另用獨立工作室。圖片傳回失敗先重讀狀態，草稿可能已建立。
- 比較下一版前保留本輪計畫與可比較的預覽。只撤回自己本輪的草稿，`discard_draft` 需 session、草稿回傳的 revision 和 draftId。核對撤回後的基底，再用新 revision 試下一版。若使用者改圖或版本不符，重讀後重新判斷，不自動覆蓋。選回較早版本時需重做該計畫並核對畫面。
- 除非使用者授權套用，停在建議版本的預覽。授權後才用 `commit_draft` 套用指定草稿，另存專案才會寫入磁碟。對照與交付要看相應輸出，含 LightCraft 精修的結果以實際精修預覽或完整匯出為準。

## CLI 使用方式

Windows 在安裝目錄呼叫 `HaishibaCli.cmd`。開發版用 `node cli.mjs`。相對路徑依執行目錄解析。即時連線有多個分頁時加 `--session ID`。

- 已連線時先讀 `status` 和 `inspect`，確認照片、明度分位數、目前參數、圖層 ID 及容量。由 `draft --plan plan.json` 產生分割預覽。預覽中可用 `export --output proof.jpg` 讀取縮圖、`export --mask 1 --output person.png` 查看單一點陣遮罩。每次 draft 從已套用狀態重新計算，重做預覽時送完整計畫。一般 AI 建議預覽需先結束。修改現有編輯依當次授權用 `commit`，保留原狀用 `discard`。工作室也有套用精修和放棄預覽按鈕。
- `export --output result.png` 匯出完整像素，`export --output edit.qingtone` 匯出含原圖的可編輯專案。兩者都可直接匯出精修預覽。使用新檔名，保護原檔。不要上傳含私人照片的編輯檔。
- 直接交付檔案、舊版服務還在執行或需要避開使用者目前編輯時，可用 `edit input.jpg --plan plan.json --output-dir take01`。獨立開啟暫時的本機工作室，需要 Chrome 或 Edge，不操作原分頁。輸出目錄須為新目錄。產生 preview.jpg、result.png、edit.qingtone 和 report.json。加 `--preview-only` 僅產生預覽和報告。可改用 RAW 或 .qingtone。空計畫 `{}` 可用於重開原編輯檔驗證。查看回傳檔案、遮罩邊緣和實際像素，計時區分計畫設計與 CLI 執行。

- 支援 batch-edit 的版本可用同一清單批次精修多張照片：`HaishibaCli.cmd batch-edit --plan batch.json --output-dir check --dry-run`。清單為 `[{"input":"a.CR3","plan":"a.json"},{"input":"b.CR3","plan":"b.json"}]`，路徑相對清單。先用 dry-run 檢查清單與檔案，再加 --preview-only 另存預覽；逐張核對畫面後使用新目錄正式匯出。全圖計畫可以共用；裁切或遮罩計畫須逐張建立。核對總 report.json 的每筆 status 和 error；失敗也不影響其他照片，重試只列失敗項並指定新目錄。未支援此指令的舊版用逐張 edit。

## 景深、明度與取色

- 從遮色片面板選 AI 景深、明度範圍或多點取色。在未裁切原圖點選取樣，查看紅色覆蓋、灰階資訊或黑白遮罩，再新增一層或與目前遮色片取交集、相加、相減。面板預覽的是這個範圍本身，套用後檢查整層。需要修改時選對基礎或附加範圍，按「重新調整範圍」。單純的範圍保留參數與點陣結果，CLI 複合條件及自備深度圖的範圍保留點陣，請一併保留原計畫和外部圖。
- AI 要先判斷人物、路徑或前後景時，可用 edit 加 --preview-only --depth-map，計畫放 {"probes":[[0.5,0.6],[0.2,0.9]]}。讀取 depth.png 和 report.json 的 probes，對照原圖查看 RGB、明度與相對遠近。即時模式用 export --depth-map --output depth.png。圖檔白近黑遠，計畫中的 depth 由 0 近至 1 遠，依每張相片分別正規化。不要拿同一組數字當作不同照片的公尺值。
- 景深依需求在本機用 Depth Anything V2 Small 估算，不會自動讀取相機內嵌景深。計畫最上層可填 "depthMap":"depth.png" 指定原圖同比例、白近黑遠的外部灰階 PNG，檔名和容量限制同遮罩。深度圖可能誤判細枝、髮絲、玻璃及重疊的物體。檢查人物與遠景是否黏在一起，必要時將主體扣除或另用空間限制修邊。模型缺少時不可假裝已取得景深。
- layer.mask 可直接用 {"source":"depth","depth":[0.73,0.92,1,1]}。其他來源也可加 depth 或 luminance 取交集。兩者皆可用四個遞增或相等的 0–1 數值，依序為選取起點、全選起點、全選終點和選取終點。首尾須不同，內外兩點相同代表硬切。四點直接定義左右過渡，兩點沿用 softness。例 {"source":"all","depth":[0.8,0.94,1,1],"luminance":[0.05,0.18,0.56,0.85],"combine":[{"op":"subtract","source":"person"}]}。依照片選擇是否使用這些條件，不必每張都套。
- 顏色選區可用 {"source":"color","samples":[[0.4,0.25],[0.63,0.41]],"tolerance":0.18} 在原圖預覽指定座標。也可用 colors 提供 1–5 個 RGB 陣列，與單個 rgb 或 samples 三擇一。任一色樣匹配即選取，注意其他同色物件。

## 計畫範例

```json
{
  "base": "current",
  "global": { "highlights": -8, "shadows": 6 },
  "layers": [
    {
      "name": "逆光衣料",
      "mask": {
        "source": "person",
        "box": [0.35, 0.40, 0.70, 0.98],
        "feather": 1,
        "combine": [
          { "op": "intersect", "source": "all", "luminance": [0, 0.55], "softness": 0.15 }
        ]
      },
      "adjustments": { "exposure": 0.35, "shadows": 12 }
    }
  ]
}
```

## 欄位

- `base` 預設 current，保留目前編輯。auto 先執行工作室預設分析，再疊加計畫。原專案已有 AI 調色層時沿用 current。可加 `photo` 檔名核對、`crop` 裁切框、`global` 全圖參數、`curves` 通道索引 0–3 對應總體及 RGB，各為五個 0–1 數值，`hsl` 色段索引 0–7 各為三個 −100 至 100 數值。曲線與色段用物件，例如 `"curves":{"0":[0,0.24,0.5,0.76,1]}`。
- `layers` 新增層需 name 和 mask。若只建一個遮罩，也可直接送單層物件。指定既有 id 可單獨更新名稱、opacity 0–100、enabled、adjustments，或用 mask 取代該層選區。重新開啟專案後先 inspect 查新 ID。超額會報錯。圖層參數包括 exposure ±3 EV、hue ±180、contrast、highlights、shadows、temperature、tint、saturation 各 ±100。局部另有 foliage、sunset 0–100 和 softLight ±100。
- 所有遮罩依未裁切、未在工作室旋轉的原圖座標，左上為原點，數值 0–1。box 為 [左,上,右,下]，crop 依旋轉後的畫面。語意來源有 subject、sky、person、vehicle、animal、trees、architecture、water、mountain。模型先辨識整張照片，再用 box 限定位置。同框多位人物需更精準時可再與多邊形或精修 PNG 取交集。
- 自訂 source 可為 all、rect 或 ellipse 加 box、polygon 加 points 頂點、linear 加兩個 points 由強至弱、color 加 rgb 三個 0–255 值及 tolerance 0.001–1，或與 JSON 同目錄、同比例的灰階 PNG 檔名。白選黑排，透明度會乘入。PNG 合計上限 16 MB。
- 先依 luminance [下限,上限] 及 softness 篩原圖預覽明度，再用 feather 0–100 羽化，單位按長邊 960 像素換算。combine 由前至後以 op 為 add、intersect、subtract 疊加子遮罩，最後執行該層的 invert。幾何、明度和組合結果會合成一張最長邊 960 的點陣遮罩。原始組合步驟保留在 JSON。專案內各層可以修改強度、調色與增減範圍。完整輸出像素取決於照片及裁切。
