# 灰柴照片工作室

本機執行的照片調色工具，可開啟 JPG、PNG 等常用圖片與相機 RAW，使用分割對照檢查調整。照片庫支援預設套用及批次匯出。局部工具包括遮色片、線性漸層與可調方向的補光。

## 選圖流程

按「AI 自動調色」後，工作室依序辨識主體、評估主體周圍的構圖與裁切，最後產生調色和局部遮色片建議。構圖檢查把 Photo Composition Critic 的視覺重量、連續性、前後景與邊緣原則轉成像素評估，與目前的裁切對照。

可以檢視裁切框或分割預覽整份建議。按下套用才會改變照片的裁切或調色，並可逐張微調遮色片。照片庫的「AI 智慧選風格」會依同一順序分析勾選的照片，等你審閱後再套用並匯出。手動選主體和裁切工具也可獨立使用。

App 的「構圖 Skill 與來源」內附 Photo Composition Critic 原文及 MIT 授權。更多來源見[第三方授權與來源](outputs/青調工作台/THIRD_PARTY_NOTICES.md)。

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
npm ci --prefix work/qingtone-ai
```

將 [SegFormer ADE20K ONNX](https://huggingface.co/Xenova/segformer-b0-finetuned-ade-512-512/blob/d3e5499fa8701ff0453ca940a8dfeae39b2f1504/onnx/model.onnx) 下載為 `work/qingtone-ai/sky.onnx`，供天空、主體和分區調色分析使用。檔案的 SHA-256 為 `3e5c18a4be395f16646438d54c42377ddc202edfa33d5eced0c9506de75c44c2`。

若要使用 AI 自動辨識場景風格，再將 [CLIP ViT-B/32 的量化 ONNX](https://huggingface.co/Xenova/clip-vit-base-patch32/blob/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/model_quantized.onnx) 下載為 `work/qingtone-ai/scene-clip.onnx`。模型載入在本機進行。

自動分析優先使用同一張預覽及同一份語意分割結果。若已配置額外的主體模型，語意分割找不到可靠範圍時再使用它。批次匯出沿用已審閱的建議。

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
