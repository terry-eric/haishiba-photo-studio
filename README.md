# 灰柴照片工作室

## Windows x64 公開版 0.2.4

[下載 Windows x64 免安裝版](https://github.com/terry-eric/haishiba-photo-studio/releases/tag/v0.2.4) · [一鍵取得完整 ZIP](https://github.com/terry-eric/haishiba-photo-studio/releases/download/v0.2.4/Get-Haishiba-0.2.4-win-x64.cmd)

1. 將 `Get-Haishiba-0.2.4-win-x64.cmd` 存到可寫入的空資料夾並雙擊。Windows 內建 curl 和 PowerShell 會從 GitHub 下載兩段分卷、核對 SHA-256 並合併為 ZIP。建議預留 14 GB。
2. 完整解壓到新的短路徑，執行 `Haishiba-Public/Haishiba.exe`。可離線啟動，無須再下載 SAM 3。
3. 若手動下載，將同版 `.zip.001` 和 `.zip.002` 放在一起，使用 7-Zip 開啟 `.001` 解壓，或在同一資料夾執行上述工具離線合併。GitHub 產生的 Source code 只含原始碼。

開啟照片即可編輯，從「專案」載入或儲存 `.qingtone`。專案可能包含原圖，分享前請確認內容。執行 `Verify.cmd` 可核對包內檔案。

需要 Windows x64、WebGL 2 瀏覽器及 [Visual C++ v14 x64 執行階段](https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist/)。啟動程式尚未簽章。使用前可比對 Release 的 SHA-256。舊版請先存檔並從系統匣結束，使用新資料夾啟動。工作室僅監聽本機，資料夾權限及偏好不會跨連接埠自動搬移。

### 內附 Meta SAM 3，可離線選取

Windows 套件內附 Node.js、Python、RAW 解碼器、U²-NetP、CLIP、Depth Anything V2 Small 與 LightCraft 0.23.0 命令列引擎。日常修圖、主體選取、手動遮罩、智慧布光、景深和畫質檢查無需登入 GPT。另接 AI 助手時，請自行確認預覽圖片的傳送範圍。

- [SAM 3（Segment Anything Model 3）](https://github.com/facebookresearch/sam3) 由 Meta 開發。本版隨附 [facebook/sam3](https://huggingface.co/facebook/sam3) 原始權重與詞表，由 [LightCraft 0.23.0](https://github.com/storytold/lightcraft/releases/tag/v0.23.0) 在本機執行。使用與散布請遵守 [SAM License](packaging/windows/SAM-LICENSE.txt)，套件內含完整條款 `licenses/SAM-LICENSE.txt`。
- 主體、天空及指定類別由 SAM 3 直接選取，搭配原圖和景深修邊。自動調色和智慧布光共用選取流程。舊遮罩保持原樣，重選後才會套用新版。可用 `Models.cmd --check` 檢查模型。
- [NVIDIA SegFormer](https://github.com/NVlabs/SegFormer/blob/65fa8cfa9b52b6ee7e8897a98705abf8570f9e32/LICENSE) 僅供非商業研究或評估，權重未隨附。SAM 3 缺少時保留舊版選取流程。

### 重新打包

從上述 Meta 模型頁依授權取得 `model.safetensors`、`merges.txt`、`vocab.json` 放在同一目錄，或使用已驗證的免安裝版內的 `runtime/lightcraft/LightCraftData/models/sam3`。用 PowerShell 7 x64 執行 `./packaging/windows/Build-Installer.ps1 -SamFrom 'D:\models\sam3'`。打包工具比對三個 SHA-256，再產生完整 ZIP、兩個分卷、下載工具和校驗清單。模型檔僅隨 Release 提供。

### 開源授權

灰柴原創程式可擇一使用 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE)。第三方引擎、模型、字型、調色預設與構圖參考依各自授權。[NOTICE](NOTICE) · [第三方來源](outputs/青調工作台/THIRD_PARTY_NOTICES.md) · [Windows 元件](packaging/windows/THIRD-PARTY.txt)

本機執行的照片調色工具，可開啟 JPG、PNG 等常用圖片與相機 RAW，使用分割對照檢查調整。照片庫支援預設套用及批次匯出。局部工具包括遮色片、線性漸層與可調方向的補光。

照片庫會配對同名的成品圖片與 `.qingtone` 編輯檔。兩者可放在同一個資料夾，或分別放在同一層的 `JPG` 和 `Projects`。選擇上層資料夾後按「開專案」，即可載入內含的原圖、裁切與遮色片。照片有調色時才提供原色與調色的分割對照。

## 選圖流程

按「AI 自動調色」後，工作室依序辨識主體、評估主體周圍的構圖與裁切，最後產生調色和局部遮色片建議。構圖檢查把 Photo Composition Critic 的視覺重量、連續性、前後景與邊緣原則轉成像素評估，與目前的裁切對照。

可以檢視裁切框或分割預覽整份建議。按下套用才會改變照片的裁切或調色，並可逐張微調遮色片。照片庫的「AI 智慧選風格」會依同一順序分析勾選的照片，等你審閱後再套用並匯出。手動選主體和裁切工具也可獨立使用。

App 的「構圖 Skill 與來源」內附 Photo Composition Critic 原文及 MIT 授權。更多來源見[第三方授權與來源](outputs/青調工作台/THIRD_PARTY_NOTICES.md)。

### 自動選取主體與邊緣

灰柴會在原圖色彩與模型選區交界處比對兩側像素，減少主體提亮時帶到的背景。智慧布光使用與修圖畫布相同的遮罩座標，避免裁切或旋轉後外圍調整錯位。這些改動在工作室內運作，不需安裝 Codex Skill。

已儲存的遮罩不會自動改寫。要比較新效果，請在原圖副本重新選取主體，開啟遮罩預覽，放大檢查髮絲、細桿與物件空隙。當背景與主體顏色相近，或模型把相連的家具也當成主體時，仍需用筆刷增減選區。

## Codex 修圖 Skill

Windows 免安裝版已內附[灰柴修圖 Skill](skills/haishiba-photo-studio/SKILL.md)。只用灰柴工作室可以直接開啟程式。想讓 Codex 協助修圖，完整解壓縮後**雙擊 `Haishiba-Public\InstallSkill.cmd`**，完成後重啟 Codex 並開新對話。安裝使用內附的 Node.js，不需連網，也不修改 MCP 設定。

安裝位置預設為 `%USERPROFILE%\.codex\skills\haishiba-photo-studio`，也支援自訂 `CODEX_HOME`。搬移免安裝資料夾後請重新執行。內容與位置相同會直接略過。遇到已有的不同版本，按 Enter 保留原版，輸入 Y 才會先將整個舊資料夾備份到 Codex 目錄下的 `skill-backups` 再更新。

- **一般調色**　「用灰柴把這張修得更有深度，保留白毛細節。」會沿用現場光向。
- **模擬打光**　「只幫這張從右上方加一道窗光，跟原版並排。」會另存標明模擬打光的版本。

模擬打光在 Skill 中預設關閉，只接受當次明確指定的照片或批次。此設定只影響助手的修圖流程，工作室內的手動工具和自動調色功能維持原有行為。

## 從原始碼建置 Windows 公開版

使用 PowerShell 7、Node.js 24 與 npm、.NET Framework x64 編譯器。在儲存庫根目錄執行以下命令。建置腳本只複製列出的應用程式檔案，從上游取得相依套件，輸出至 `work/windows-build/release`。重建時可指定空的 `-OutputDirectory`。已驗證的相同相依套件快取可用 `-RuntimeFrom` 指定，內容指紋不符就停止。一般建置不需要此參數。

```powershell
pwsh -File packaging/windows/Build-Installer.ps1
```

不含二進位檔案的原始碼模式請依下節安裝 npm 相依套件。LightCraft 功能另需將 Windows 發行包的 `runtime/lightcraft` 連同其授權放至儲存庫同名目錄。未安裝額外模型時，請使用一般主體或手動遮罩。

## 本機啟動

使用 Node.js 24 與支援 WebGL 2 的瀏覽器。從儲存庫根目錄執行下列指令，再開啟 [本機工作室](http://localhost:4177/)。

```powershell
node "outputs/青調工作台/server.mjs"
```

JPG 手動調色與選圖流程可直接使用。若要連接本機照片庫，先把 `PHOTO_STUDIO_LIBRARY` 設成自己的照片目錄，再啟動伺服器。

### RAW 與本機 AI

在 Windows 可使用 Python 3.12 安裝 RAW 功能。若有多個 Python，將 `PHOTO_STUDIO_PYTHON` 設為安裝後要使用的 Python 執行檔路徑。

```powershell
python -m pip install --target work/qingtone-raw rawpy==0.28.0 Pillow
npm ci --ignore-scripts --prefix work/qingtone-ai
```

從原始碼啟動時，可以將 [U²-NetP ONNX](https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx) 下載為 `work/qingtone-ai/u2netp.onnx`，供主體和分區調色分析使用。若符合 [NVIDIA SegFormer 研究與評估授權](https://github.com/NVlabs/SegFormer/blob/master/LICENSE)，也可自備 [SegFormer ADE20K ONNX](https://huggingface.co/Xenova/segformer-b0-finetuned-ade-512-512/blob/d3e5499fa8701ff0453ca940a8dfeae39b2f1504/onnx/model.onnx) 放在 `work/qingtone-ai/sky.onnx`，供天空與場景分區使用。

若要使用 AI 自動辨識場景風格，再將 [CLIP ViT-B/32 的量化 ONNX](https://huggingface.co/Xenova/clip-vit-base-patch32/blob/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/model_quantized.onnx) 下載為 `work/qingtone-ai/scene-clip.onnx`。模型載入在本機進行。

自動分析優先使用同一張預覽及同一份語意分割結果。若已配置額外的主體模型，語意分割找不到可靠範圍時再使用它。批次匯出沿用已審閱的建議。

## 批次裁切

在「照片庫」勾選照片，將「批次處理」設為「只裁切 1:1（置中）」。可以先在同一個工作室分頁預覽第一張，再回到照片庫匯出選取的照片。

工作室單張與批次匯出預設使用未壓縮的 PNG，保留裁切後的原生像素尺寸。用公開版 CLI 也可一次裁切多張單張 JPG、PNG、WebP 或 AVIF，預設以原生尺寸輸出 PNG。需要 JPG 時可選 `--format jpeg`。新資料夾內含 `Photos.zip` 和 `Preview.jpg`，預覽的編號對應 ZIP 檔名開頭。從原始碼執行時，請使用裝有 Pillow 的 Python。

```powershell
HaishibaCli.cmd crop --ratio 1:1 --output-dir ".\square" ".\IMG_01.JPG" ".\IMG_02.JPG"
```

裁切在本機完成，不需要工作室分頁或 AI 模型。輸出需指定新資料夾，若中途失敗可以用同一路徑重試。要逐張移動主體位置時，可在工作室使用手動裁切。

## CLI 批次精修

先準備 JSON 清單，明確指定每張照片與它的精修計畫（相對路徑以清單所在資料夾為準）。支援單張精修原有的 RAW、一般相片及 .qingtone 格式；同一份全圖調整計畫可以重用。有裁切或遮色片時須逐張建立各自計畫，避免誤用另一張照片的遮罩。

~~~json
[
  {"input":"IMG_01.CR3","plan":"grade.json"},
  {"input":"IMG_02.CR3","plan":"grade.json"},
  {"input":"IMG_03.jpg","plan":"third-mask.json"}
]
~~~

~~~powershell
HaishibaCli.cmd batch-edit --plan batch.json --output-dir .\check --dry-run
HaishibaCli.cmd batch-edit --plan batch.json --output-dir .\proof --preview-only
HaishibaCli.cmd batch-edit --plan batch.json --output-dir .\final
~~~

先以 dry-run 檢查清單、路徑及計畫檔，不會建立輸出，也不代表已完成解碼、遮罩或渲染。preview-only 只保存預覽；正式輸出每張完整像素 PNG、可編輯專案及報告，使用新資料夾保存前一輪。批次依順序在獨立本機工作室執行，不影響原分頁或原檔。逐張錯誤寫入總 report.json，其餘照片繼續；任一失敗時 CLI 回傳非零狀態。失敗照片請單獨將清單縮小後使用新資料夾重跑。

## FastLoop 互動精修

在解壓縮後的 Windows 目錄中開啟 PowerShell。獨立精修需要 Edge 或 Chrome 與未使用的輸出資料夾。

```powershell
.\HaishibaCli.cmd edit photo.CR3 --loop --insights --output-dir first
```

等候第一張預覽與版本號，接著在同一程序每行輸入一筆 JSON。下例新增柔光並微調曝光，最後儲存 PNG、專案及修改記錄。

```jsonl
{"op":"patch","rev":1,"layers":[{"name":"柔光","mask":{"source":"ellipse","box":[0.25,0.2,0.5,0.6],"feather":20},"adjustments":{"exposure":0.2}}]}
{"op":"patch","rev":2,"layers":[{"id":1,"adjustments":{"exposure":0.35}}]}
{"op":"finish","rev":3}
```

不需分析可省略 `--insights`。重開同一張照片可換為 `--reuse-insights first`，原圖及遮罩校驗不符將拒絕套用。需要完整參數、故障排查及 MCP 設定時，請參閱[使用說明](packaging/windows/使用說明.txt)。

## AI 自訂精修

遮色片面板支援 AI 景深、明度兩端獨立漸變與多點取色。Windows 安裝包包含 [Depth Anything V2 Small ONNX](https://huggingface.co/onnx-community/depth-anything-v2-small)（Apache 2.0）。手動部署可依 packaging/windows/Build-Installer.ps1 的版本和 SHA-256 驗證模型，放在 work/qingtone-ai/depth-v2-small.onnx。僅在要求景深時載入本機模型。灰階深度圖與取樣指令見下方說明。

[精修指令與 JSON 範例](precision.md) 說明獨立編輯、即時預覽、遮罩組合、分層修改和原尺寸匯出。

## CLI 即時控制

在啟動工作室的終端設定 `$env:PHOTO_STUDIO_CONTROL='1'`，再執行本機啟動指令。開啟 [可即時控制的工作室](http://localhost:4177/?live=1)，或在工作室按「連接 CLI」。請保留該分頁，指令會直接更新同一個畫面。

```powershell
node "outputs/青調工作台/cli.mjs" review --ratio 16:9
node "outputs/青調工作台/cli.mjs" review --next-raw --ratio 16:9
```

這會用目前分頁的照片，依序產生構圖、調色與遮色片建議，並顯示相同裁切的分割預覽。要先開啟照片可加 `--photo ID`，或用 `--next-raw` 從已設定的本機照片庫挑一張未開啟的 RAW。照片成功在編輯器開啟後，紀錄會保留在該瀏覽器，照片庫可以勾選「只看未開啟」。輸出的 `elapsedMs` 是 CLI 執行時間。

```powershell
node "outputs/青調工作台/cli.mjs" list .CR3
node "outputs/青調工作台/cli.mjs" open "照片ID"
node "outputs/青調工作台/cli.mjs" analyze
node "outputs/青調工作台/cli.mjs" preview
node "outputs/青調工作台/cli.mjs" status
```

也可以按 App 內的套用按鈕，或明確執行 `apply all` 或 `apply grade`。若同時連接多個分頁，使用 `sessions` 查看後加上 `--session ID`。使用非預設連接埠時，CLI 加上 `--port`。伺服器僅監聽本機迴路位址，CLI 金鑰保存在目前系統使用者的資料目錄。

開著的工作室分頁會自動重連，重新整理後也會沿用同一個分頁的連線識別。CLI 會短暫等待尚未派送的指令，讓分頁有時間恢復連線。分頁關閉後，重新開啟即時工作室網址即可自動連線。

Windows 公開版內附 `HaishibaCli.cmd`。即時預覽使用 [http://127.0.0.1:47916/?live=1](http://127.0.0.1:47916/?live=1)，預覽分頁與 CLI 都需要能連到工作室所在 Windows 的本機服務。若右側面板無法連到該本機服務，可在同一台 Windows 的瀏覽器開啟。從原始碼啟動時，要從 CLI 掃描照片資料夾，可先設定 `PHOTO_STUDIO_LIBRARY`。
