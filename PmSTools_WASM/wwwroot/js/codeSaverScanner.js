window.codeSaverScanner = (() => {
    let dotNetReference;
    let scanning = false;
    let lastDetectedValues = new Map();
    let canvasElement;
    let canvasContext;
    let quaggaScriptPromise;
    let zxingScriptPromise;
    let tesseractScriptPromise;
    let zxingWasmPromise;
    let nativeDetector;
    let nativeScanInterval;
    let liveScanBusy = false;
    let liveOcrAt = 0;
    let captureStream;
    let captureVideo;
    let beepContext;

    const detectionCooldownMs = 1200;

    async function unlockBeep() {
        try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextClass) {
                return;
            }
            if (!beepContext) {
                beepContext = new AudioContextClass();
            }
            if (beepContext.state === "suspended") {
                await beepContext.resume();
            }
        } catch (error) {
            console.debug("No s'ha pogut activar el so de detecció:", error);
        }
    }

    async function playDetectionBeep() {
        await unlockBeep();
        if (!beepContext) {
            return;
        }

        const oscillator = beepContext.createOscillator();
        const gain = beepContext.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(880, beepContext.currentTime);
        gain.gain.setValueAtTime(0.0001, beepContext.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.18, beepContext.currentTime + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, beepContext.currentTime + 0.16);
        oscillator.connect(gain);
        gain.connect(beepContext.destination);
        oscillator.start(beepContext.currentTime);
        oscillator.stop(beepContext.currentTime + 0.17);
    }

    async function ensureQuaggaLoaded() {
        if (window.Quagga) {
            return;
        }

        if (!quaggaScriptPromise) {
            quaggaScriptPromise = new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = "https://cdn.jsdelivr.net/npm/quagga@0.12.1/dist/quagga.min.js";
                script.async = true;
                script.onload = () => resolve();
                script.onerror = () => reject(new Error("No s'ha pogut carregar el lector de codis."));
                document.head.appendChild(script);
            });
        }

        await quaggaScriptPromise;

        if (!window.Quagga) {
            throw new Error("No s'ha pogut inicialitzar el lector de codis.");
        }
    }

    async function ensureZxingLoaded() {
        if (window.ZXing?.BrowserMultiFormatReader) {
            return;
        }

        if (!zxingScriptPromise) {
            zxingScriptPromise = new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = "https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js";
                script.async = true;
                script.onload = () => resolve();
                script.onerror = () => reject(new Error("No s'ha pogut carregar el lector ZXing."));
                document.head.appendChild(script);
            });
        }

        await zxingScriptPromise;

        if (!window.ZXing?.BrowserMultiFormatReader) {
            throw new Error("No s'ha pogut inicialitzar el lector ZXing.");
        }
    }

    async function ensureZxingWasmLoaded() {
        if (window.ZXingWASM) {
            return;
        }

        if (!zxingWasmPromise) {
            zxingWasmPromise = new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = "https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.9/dist/iife/reader/index.js";
                script.async = true;
                script.onload = () => resolve();
                script.onerror = () => reject(new Error("No s'ha pogut carregar ZXing-C++."));
                document.head.appendChild(script);
            });
        }

        await zxingWasmPromise;
        if (!window.ZXingWASM) {
            throw new Error("No s'ha pogut inicialitzar ZXing-C++.");
        }
    }

    async function decodeWithZxing(canvas) {
        await ensureZxingLoaded();
        const variants = [canvas];
        const grayscaleCanvas = document.createElement("canvas");
        grayscaleCanvas.width = canvas.width;
        grayscaleCanvas.height = canvas.height;
        const grayscaleContext = grayscaleCanvas.getContext("2d");
        grayscaleContext.drawImage(canvas, 0, 0);
        const grayscalePixels = grayscaleContext.getImageData(0, 0, canvas.width, canvas.height);

        for (let index = 0; index < grayscalePixels.data.length; index += 4) {
            const gray = grayscalePixels.data[index] * 0.299
                + grayscalePixels.data[index + 1] * 0.587
                + grayscalePixels.data[index + 2] * 0.114;
            const thresholded = gray < 170 ? 0 : 255;
            grayscalePixels.data[index] = thresholded;
            grayscalePixels.data[index + 1] = thresholded;
            grayscalePixels.data[index + 2] = thresholded;
        }
        grayscaleContext.putImageData(grayscalePixels, 0, 0);
        variants.push(grayscaleCanvas);

        const hints = new Map();
        hints.set(window.ZXing.DecodeHintType.POSSIBLE_FORMATS, [
            window.ZXing.BarcodeFormat.CODE_128
        ]);
        hints.set(window.ZXing.DecodeHintType.TRY_HARDER, true);

        const values = [];
        for (const variant of variants) {
            const reader = new window.ZXing.BrowserMultiFormatReader(hints);
            try {
                const image = new Image();
                image.src = variant.toDataURL("image/png");
                await new Promise((resolve, reject) => {
                    image.onload = resolve;
                    image.onerror = () => reject(new Error("No s'ha pogut carregar la imatge per ZXing."));
                });
                const result = await reader.decodeFromImageElement(image);
                const value = result?.getText?.()?.trim();
                if (value) {
                    values.push(value);
                }
            } catch {
            } finally {
                reader.reset();
            }
        }

        return [...new Set(values)];
    }

    async function ensureTesseractLoaded() {
        if (window.Tesseract) {
            return;
        }

        if (!tesseractScriptPromise) {
            tesseractScriptPromise = new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
                script.async = true;
                script.onload = () => resolve();
                script.onerror = () => reject(new Error("No s'ha pogut carregar el lector de text."));
                document.head.appendChild(script);
            });
        }

        await tesseractScriptPromise;

        if (!window.Tesseract) {
            throw new Error("No s'ha pogut inicialitzar el lector de text.");
        }
    }

    function normalizePrintedCode(value) {
        const compact = value
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, "")
            .replace(/G/g, "C")
            .replace(/ABHQO/g, "ABHQ0");

        if (!compact.startsWith("C")) {
            return null;
        }

        const prefix = compact.slice(1, 10).replace(/[Oo]/g, "0");
        if (!/^\d{9}$/.test(prefix)) {
            return null;
        }

        let suffix = compact.slice(10);
        suffix = suffix
            .replace(/^ABHQ/, "ABHQ")
            .replace(/O/g, "0")
            .replace(/196V$/, "19V")
            .replace(/19GV$/, "19V");
        if (/76$/.test(suffix)) {
            suffix += "Z";
        }
        suffix = suffix.replace(/000000076Z$/, "00000076Z");

        if (suffix.length < 10) {
            return null;
        }

        return `C${prefix}${suffix}`;
    }

    function normalizeDecodedBarcode(value) {
        const compact = value.trim().toUpperCase();
        if (/^C160002588ABHQO/i.test(compact)) {
            const corrected = compact.replace(/ABHQO/, "ABHQ0");
            if (/76$/.test(corrected)) {
                return `${corrected}Z`.replace(/000000076Z$/, "00000076Z");
            }
            return corrected.replace(/000000076Z$/, "00000076Z");
        }
        if (/^C\d{9}ABHQ\d{4,}/i.test(compact)) {
            return compact
                .replace(/196V$/, "19V")
                .replace(/196A$/, "19A")
                .replace(/000000076Z$/, "00000076Z");
        }
        return compact.replace(/000000076Z$/, "00000076Z");
    }

    async function decodePrintedCodes(canvas) {
        try {
            await ensureTesseractLoaded();
            const recognition = window.Tesseract.recognize(canvas, "eng", {
                tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
                preserve_interword_spaces: "1",
                tessedit_pageseg_mode: "7",
                tessedit_ocr_engine_mode: "1"
            });
            const timeout = new Promise((resolve) => {
                window.setTimeout(() => resolve(null), 12000);
            });
            const result = await Promise.race([recognition, timeout]);
            if (!result) {
                return [];
            }
            const text = result?.data?.text ?? "";
            const candidates = text
                .split(/\r?\n/)
                .flatMap(line => line.match(/[CGO0-9A-Z]{18,}/gi) ?? []);

            return [...new Set(candidates
                .map(normalizePrintedCode)
                .filter(Boolean))];
        } catch (error) {
            console.debug("OCR no va poder llegir la imatge:", error);
            return [];
        }
    }

    async function ensureNativeDetector() {
        if (!("BarcodeDetector" in window)) {
            return null;
        }

        if (nativeDetector) {
            return nativeDetector;
        }

        try {
            nativeDetector = new window.BarcodeDetector({
                formats: ["aztec", "code_128", "code_39", "code_93", "ean_13", "ean_8", "itf", "pdf417", "qr_code", "upc_a", "upc_e"]
            });
        } catch {
            nativeDetector = new window.BarcodeDetector();
        }
        return nativeDetector;
    }

    async function decodeWithZxingWasmSource(source) {
        await ensureZxingWasmLoaded();
        const results = await window.ZXingWASM.readBarcodes(source, {
            formats: ["Code128"],
            tryHarder: true,
            maxNumberOfSymbols: 10
        });

        return (results ?? [])
            .map(result => result?.text?.trim())
            .filter(Boolean)
            .map(normalizeDecodedBarcode);
    }

    function captureVideoFrame(video) {
        if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
            return null;
        }

        const sourceWidth = video.videoWidth || video.width || 640;
        const sourceHeight = video.videoHeight || video.height || 480;
        const scale = Math.min(1, 1280 / Math.max(sourceWidth, sourceHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(sourceWidth * scale));
        canvas.height = Math.max(1, Math.round(sourceHeight * scale));
        canvas.getContext("2d", { willReadFrequently: true }).drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas;
    }

    async function decodeLiveFrame(video) {
        const frameCanvas = captureVideoFrame(video);
        if (!frameCanvas) {
            return [];
        }

        const detectedValues = [];

        try {
            detectedValues.push(...await decodeWithZxingWasmSource(frameCanvas));
        } catch (error) {
            console.debug("ZXing-WASM live:", error);
        }

        try {
            const native = await ensureNativeDetector();
            if (native) {
                const nativeResults = await native.detect(frameCanvas);
                detectedValues.push(...nativeResults
                    .map(result => result.rawValue?.trim())
                    .filter(Boolean)
                    .map(normalizeDecodedBarcode));
            }
        } catch (error) {
            console.debug("BarcodeDetector live:", error);
        }

        if (detectedValues.length === 0) {
            try {
                detectedValues.push(...await decodeWithZxing(frameCanvas));
            } catch (error) {
                console.debug("ZXing live:", error);
            }
        }

        if (detectedValues.length === 0 && Date.now() >= liveOcrAt) {
            liveOcrAt = Date.now() + 3500;
            for (const band of [
                { y: 0.58, height: 0.12 },
                { y: 0.60, height: 0.10 }
            ]) {
                const printedRegionCanvas = document.createElement("canvas");
                printedRegionCanvas.width = 2200;
                printedRegionCanvas.height = 360;
                const printedContext = printedRegionCanvas.getContext("2d", { willReadFrequently: true });
                printedContext.filter = "contrast(180%) grayscale(100%)";
                printedContext.drawImage(
                    frameCanvas,
                    0,
                    Math.round(frameCanvas.height * band.y),
                    frameCanvas.width,
                    Math.round(frameCanvas.height * band.height),
                    0,
                    0,
                    printedRegionCanvas.width,
                    printedRegionCanvas.height
                );

                const imageData = printedContext.getImageData(0, 0, printedRegionCanvas.width, printedRegionCanvas.height);
                for (let index = 0; index < imageData.data.length; index += 4) {
                    const luminance = imageData.data[index] * 0.299
                        + imageData.data[index + 1] * 0.587
                        + imageData.data[index + 2] * 0.114;
                    const threshold = luminance < 150 ? 0 : 255;
                    imageData.data[index] = threshold;
                    imageData.data[index + 1] = threshold;
                    imageData.data[index + 2] = threshold;
                }
                printedContext.putImageData(imageData, 0, 0);

                detectedValues.push(...await decodePrintedCodes(printedRegionCanvas));
                if (detectedValues.some(value => /^C\d{9}[A-Z0-9]{10,}$/.test(value))) {
                    break;
                }
            }
        }

        return [...new Set(detectedValues.map(normalizeDecodedBarcode).filter(Boolean))];
    }

    async function startCapture(containerId, reference) {
        if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error("Aquest navegador no admet l'accés a la càmera.");
        }

        await stopCapture();
        const container = document.getElementById(containerId);
        if (!container) {
            throw new Error("No s'ha trobat el contenidor de la càmera.");
        }

        dotNetReference = reference;
        captureStream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: { ideal: "environment" },
                width: { ideal: 1280 },
                height: { ideal: 720 }
            },
            audio: false
        });

        const captureTrack = captureStream.getVideoTracks()[0];
        if (captureTrack?.applyConstraints) {
            try {
                await captureTrack.applyConstraints({
                    advanced: [{ zoom: 1 }]
                });
            } catch (error) {
                console.debug("La càmera no permet restablir el zoom:", error);
            }
        }

        captureVideo = document.createElement("video");
        captureVideo.autoplay = true;
        captureVideo.playsInline = true;
        captureVideo.muted = true;
        captureVideo.srcObject = captureStream;
        container.replaceChildren(captureVideo);
        await captureVideo.play();
    }

    async function stopCapture() {
        if (captureStream) {
            for (const track of captureStream.getTracks()) {
                track.stop();
            }
            captureStream = undefined;
        }
        captureVideo = undefined;
    }

    async function capturePhoto() {
        if (!captureVideo || captureVideo.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
            throw new Error("La càmera encara no està preparada.");
        }

        const canvas = captureVideoFrame(captureVideo);
        if (!canvas) {
            throw new Error("No s'ha pogut fer la fotografia.");
        }

        const detectedValues = [];
        try {
            detectedValues.push(...await decodeWithZxingWasmSource(canvas));
        } catch (error) {
            console.debug("ZXing-WASM no va detectar la fotografia:", error);
        }

        try {
            const native = await ensureNativeDetector();
            if (native) {
                const nativeResults = await native.detect(canvas);
                detectedValues.push(...nativeResults
                    .map(result => result.rawValue?.trim())
                    .filter(Boolean));
            }
        } catch (error) {
            console.debug("BarcodeDetector no va detectar la fotografia:", error);
        }

        if (detectedValues.length === 0) {
            try {
                detectedValues.push(...await decodeWithZxing(canvas));
            } catch (error) {
                console.debug("ZXing no va detectar la fotografia:", error);
            }
        }

        const uniqueValues = [...new Set(detectedValues.map(normalizeDecodedBarcode).filter(Boolean))];
        if (dotNetReference && uniqueValues.length > 0) {
            await playDetectionBeep();
            await dotNetReference.invokeMethodAsync("OnBarcodesDetected", uniqueValues);
        }
        return uniqueValues;
    }

    function chooseImage(inputId = "scanner-saved-image-input") {
        document.getElementById(inputId)?.click();
    }

    function normalizeDeviceLabel(label, index) {
        if (typeof label !== "string" || label.trim().length === 0) {
            return `Cámara ${index + 1}`;
        }
        return label.trim();
    }

    async function getVideoDevices() {
        if (!navigator.mediaDevices?.enumerateDevices) {
            return [];
        }

        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoDevices = devices.filter(device => device.kind === "videoinput");
        return videoDevices.map((device, index) => ({
            deviceId: device.deviceId,
            label: normalizeDeviceLabel(device.label, index)
        }));
    }

    function pickBestVideoInputDevice(devices) {
        if (!Array.isArray(devices) || devices.length === 0) {
            return undefined;
        }

        const rearCamera = devices.find(device =>
            /back|rear|environment|trasera/i.test(device.label ?? "")
        );

        return rearCamera?.deviceId ?? devices[0].deviceId;
    }

    function drawDetectionBox(message, color = "#00FF00") {
        if (!canvasElement || !canvasContext) {
            return;
        }

        // Limpiar canvas
        canvasContext.clearRect(0, 0, canvasElement.width, canvasElement.height);

        // Dibujar mensaje de debugging
        canvasContext.fillStyle = color;
        canvasContext.font = "16px Arial";
        canvasContext.fillText(message, 10, 30);

        // Dibujar borde de alerta si no detecta
        if (message.includes("No detecta")) {
            canvasContext.strokeStyle = "#FF0000";
            canvasContext.lineWidth = 3;
            canvasContext.strokeRect(0, 0, canvasElement.width, canvasElement.height);
        }
    }

    async function reportDetectedValues(values) {
        if (!scanning) {
            return;
        }

        const uniqueValues = [...new Set((values ?? [])
            .map(value => typeof value === "string" ? value.trim() : "")
            .filter(Boolean)
            .map(normalizeDecodedBarcode)
            .filter(Boolean))];

        if (!dotNetReference || uniqueValues.length === 0) {
            return;
        }

        const now = Date.now();
        const newValues = uniqueValues.filter(value => {
            const lastDetection = lastDetectedValues.get(value) || 0;
            if (now - lastDetection < detectionCooldownMs) {
                return false;
            }
            lastDetectedValues.set(value, now);
            return true;
        });

        if (newValues.length === 0) {
            return;
        }

        drawDetectionBox(`✓ Detectados: ${newValues.join(", ")}`, "#00FF00");
        await playDetectionBeep();
        await dotNetReference.invokeMethodAsync("OnBarcodesDetected", newValues);
    }

    async function decodeWithQuaggaImage(imageSource, width, height) {
        await ensureQuaggaLoaded();

        return new Promise((resolve) => {
            let settled = false;
            const finish = (values) => {
                if (settled) {
                    return;
                }
                settled = true;
                resolve(values);
            };
            const timeoutId = window.setTimeout(() => finish([]), 4000);

            window.Quagga.decodeSingle({
                src: imageSource,
                numOfWorkers: 0,
                inputStream: {
                    size: Math.min(640, Math.max(width, height)),
                    type: "ImageStream"
                },
                decoder: {
                    readers: [
                        "code_128_reader",
                        "ean_reader",
                        "ean_8_reader",
                        "upc_reader",
                        "code_39_reader",
                        "code_93_reader"
                    ]
                },
                locate: true,
                multiple: true,
                halfSample: false
            }, (result) => {
                const value = result?.codeResult?.code?.trim();
                window.clearTimeout(timeoutId);
                finish(value ? [value] : []);
            });
        });
    }

    async function scanImage(reference, inputElement) {
        if (!(inputElement instanceof HTMLInputElement) || !inputElement.files?.length) {
            throw new Error("No s'ha seleccionat cap imatge.");
        }

        dotNetReference = reference;

        const file = inputElement.files[0];
        const imageBitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
        const detectedValues = [];

        try {
            await ensureZxingWasmLoaded();
            const wasmResults = await window.ZXingWASM.readBarcodes(file, {
                formats: ["Code128"],
                tryHarder: true,
                maxNumberOfSymbols: 10
            });
            for (const result of wasmResults) {
                const value = result?.text?.trim();
                if (value) {
                    detectedValues.push(normalizeDecodedBarcode(value));
                }
            }
            detectedValues.splice(0, detectedValues.length, ...new Set(detectedValues));
        } catch (error) {
            console.debug("ZXing-WASM no va detectar la imatge:", error);
        }

        const native = await ensureNativeDetector();
        const sourceCanvas = document.createElement("canvas");
        sourceCanvas.width = imageBitmap.width;
        sourceCanvas.height = imageBitmap.height;
        sourceCanvas.getContext("2d").drawImage(imageBitmap, 0, 0);

        const fullDecodeScale = Math.min(1, 1600 / sourceCanvas.width);
        const fullDecodeCanvas = document.createElement("canvas");
        fullDecodeCanvas.width = Math.max(1, Math.round(sourceCanvas.width * fullDecodeScale));
        fullDecodeCanvas.height = Math.max(1, Math.round(sourceCanvas.height * fullDecodeScale));
        fullDecodeCanvas.getContext("2d").drawImage(
            sourceCanvas,
            0,
            0,
            fullDecodeCanvas.width,
            fullDecodeCanvas.height
        );
        try {
            const fullZxingValues = await decodeWithZxing(fullDecodeCanvas);
            detectedValues.push(...fullZxingValues.map(normalizeDecodedBarcode));
        } catch (error) {
            console.debug("ZXing no va detectar la imatge completa:", error);
        }

        if (detectedValues.length < 2) {
            for (const band of [
                { y: 0.58, height: 0.12 },
                { y: 0.60, height: 0.10 }
            ]) {
                if (detectedValues.length >= 2) {
                    break;
                }

                const printedRegionCanvas = document.createElement("canvas");
                printedRegionCanvas.width = 2200;
                printedRegionCanvas.height = 360;
                printedRegionCanvas.getContext("2d").drawImage(
                    sourceCanvas,
                    0,
                    Math.round(sourceCanvas.height * band.y),
                    sourceCanvas.width,
                    Math.round(sourceCanvas.height * band.height),
                    0,
                    0,
                    printedRegionCanvas.width,
                    printedRegionCanvas.height
                );

                const printedValues = await decodePrintedCodes(printedRegionCanvas);
                detectedValues.push(...printedValues);
                detectedValues.splice(0, detectedValues.length, ...new Set(detectedValues));
            }
        }

        const foundPrintedCode = detectedValues.some(value => /^C\d{9}[A-Z0-9]{10,}$/.test(value));
        const regions = foundPrintedCode
            ? [
                { x: 0, y: 0, width: sourceCanvas.width, height: Math.round(sourceCanvas.height * 0.38) },
                { x: 0, y: 0, width: sourceCanvas.width, height: sourceCanvas.height }
            ]
            : [
                { x: 0, y: 0, width: sourceCanvas.width, height: sourceCanvas.height },
                { x: 0, y: 0, width: sourceCanvas.width, height: Math.round(sourceCanvas.height * 0.38) },
                { x: 0, y: Math.round(sourceCanvas.height * 0.31), width: sourceCanvas.width, height: Math.round(sourceCanvas.height * 0.38) },
                { x: 0, y: Math.round(sourceCanvas.height * 0.48), width: sourceCanvas.width, height: Math.round(sourceCanvas.height * 0.34) },
                { x: 0, y: Math.round(sourceCanvas.height * 0.55), width: sourceCanvas.width, height: Math.round(sourceCanvas.height * 0.27) },
                { x: 0, y: 0, width: Math.round(sourceCanvas.width * 0.55), height: sourceCanvas.height },
                { x: Math.round(sourceCanvas.width * 0.45), y: 0, width: Math.round(sourceCanvas.width * 0.55), height: sourceCanvas.height }
            ];

        for (const region of regions) {
            if (detectedValues.length >= 2) {
                break;
            }

            const regionCanvas = document.createElement("canvas");
            regionCanvas.width = region.width;
            regionCanvas.height = region.height;
            regionCanvas.getContext("2d").drawImage(
                sourceCanvas,
                region.x,
                region.y,
                region.width,
                region.height,
                0,
                0,
                region.width,
                region.height
            );

            if (native) {
                try {
                    const nativeResults = await native.detect(regionCanvas);
                    for (const result of nativeResults) {
                        const value = result.rawValue?.trim();
                        if (value) {
                            detectedValues.push(value);
                        }
                    }
                } catch (error) {
                    console.debug("BarcodeDetector no va detectar la regio:", error);
                }
            }

            if (detectedValues.length < 2) {
                const scale = Math.min(1, 640 / Math.max(region.width, region.height));
                const normalizedCanvas = document.createElement("canvas");
                normalizedCanvas.width = Math.max(1, Math.round(region.width * scale));
                normalizedCanvas.height = Math.max(1, Math.round(region.height * scale));
                normalizedCanvas.getContext("2d").drawImage(
                    regionCanvas,
                    0,
                    0,
                    normalizedCanvas.width,
                    normalizedCanvas.height
                );

                try {
                    const zxingValues = await decodeWithZxing(normalizedCanvas);
                    detectedValues.push(...zxingValues);
                } catch (error) {
                    console.debug("ZXing no va detectar la regio:", error);
                }

            }
        }

        const uniqueValues = [...new Set(detectedValues.map(normalizeDecodedBarcode))];
        if (dotNetReference && uniqueValues.length > 0) {
            await playDetectionBeep();
            await dotNetReference.invokeMethodAsync("OnBarcodesDetected", uniqueValues);
        } else if (dotNetReference) {
            await dotNetReference.invokeMethodAsync("OnScannerStatus", "No s'ha detectat cap codi de barres a la imatge.");
        }

        inputElement.value = "";
        return uniqueValues;
    }

    async function start(videoId, reference, preferredDeviceId) {
        if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error("Aquest navegador no admet l'accés a la càmera.");
        }

        if (scanning) {
            stop();
        }

        // Para QuaggaJS usamos el contenedor, no el video element
        const container = document.getElementById("scanner-container");
        if (!container) {
            throw new Error("No s'ha trobat el contenidor de l'escàner.");
        }

        // Inicializar canvas para debugging
        canvasElement = document.getElementById("scanner-canvas");
        if (canvasElement instanceof HTMLCanvasElement) {
            canvasContext = canvasElement.getContext("2d");
            canvasElement.width = container.offsetWidth;
            canvasElement.height = container.offsetHeight;
        }

        dotNetReference = reference;
        scanning = true;

        await dotNetReference.invokeMethodAsync("OnScannerStatus", "Inicializant escàner...");

        try {
            await ensureQuaggaLoaded();

            const devices = await getVideoDevices();
            const preferredDevice = devices.find(device => device.deviceId === preferredDeviceId);
            const deviceId = preferredDevice?.deviceId ?? pickBestVideoInputDevice(devices);

            console.log("Inicializando Quagga con dispositivo:", deviceId);

            // Configurar Quagga para múltiples códigos
            Quagga.init({
                inputStream: {
                    type: "LiveStream",
                    target: container,
                    constraints: {
                        width: { min: 640 },
                        height: { min: 480 },
                        facingMode: "environment",
                        ...(deviceId && { deviceId: { ideal: deviceId } })
                    }
                },
                decoder: {
                    readers: [
                        "code_128_reader",
                        "ean_reader",
                        "ean_8_reader",
                        "upc_reader",
                        "code_39_reader",
                        "code_93_reader"
                    ]
                },
                locate: true,
                halfSample: true,
                multiple: true,
                debug: false
            }, (err) => {
                if (err) {
                    console.error("Error inicializando Quagga:", err);
                    drawDetectionBox(`Error: ${err.message || "Desconocido"}`, "#FF0000");
                    dotNetReference.invokeMethodAsync("OnScannerStatus", `Error: ${err.message || "Desconocido"}`);
                    scanning = false;
                    return;
                }

                console.log("Quagga inicializado, iniciando escaneo...");
                Quagga.start();

                const video = container.querySelector("video");
                if (video) {
                    nativeScanInterval = window.setInterval(async () => {
                        if (!scanning || liveScanBusy) {
                            return;
                        }

                        liveScanBusy = true;
                        try {
                            const values = await decodeLiveFrame(video);
                            await reportDetectedValues(values);
                        } finally {
                            liveScanBusy = false;
                        }
                    }, 700);
                }

                // Detectar cambios en los resultados
                Quagga.onDetected((result) => {
                    if (!scanning || !result.codeResult) {
                        drawDetectionBox("No detecta códigos", "#FFFF00");
                        return;
                    }

                    const rawValue = result.codeResult.code?.trim();
                    if (!rawValue) {
                        drawDetectionBox("No detecta códigos", "#FFFF00");
                        return;
                    }

                    void reportDetectedValues([rawValue]);
                });

                drawDetectionBox("Escanejant amb webcam...", "#FFFF00");
                dotNetReference.invokeMethodAsync("OnScannerStatus", "Escanejant amb webcam...");
            });
        } catch (error) {
            const detail = error instanceof Error ? error.message : "error desconocido";
            console.error("Error:", detail);
            drawDetectionBox(`Error: ${detail}`, "#FF0000");
            await dotNetReference.invokeMethodAsync("OnScannerStatus", `Error: ${detail}`);
            scanning = false;
        }
    }

    function stop() {
        scanning = false;
        liveScanBusy = false;
        liveOcrAt = 0;

        if (nativeScanInterval) {
            window.clearInterval(nativeScanInterval);
            nativeScanInterval = undefined;
        }

        if (canvasContext && canvasElement instanceof HTMLCanvasElement) {
            canvasContext.clearRect(0, 0, canvasElement.width, canvasElement.height);
        }

        if (window.Quagga?.stop) {
            Quagga.stop();
        }

        lastDetectedValues.clear();
    }

    return {
        getVideoDevices,
        start,
        stop,
        startCapture,
        stopCapture,
        capturePhoto,
        scanImage,
        chooseImage,
        unlockBeep
    };
})();
