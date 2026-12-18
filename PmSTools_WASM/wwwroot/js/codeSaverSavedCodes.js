window.codeSaverSavedCodes = (() => {
    const storageKey = "codesaver.saved.codes.v1";

    function readCodes() {
        const rawData = window.localStorage.getItem(storageKey);
        if (!rawData) {
            return [];
        }

        try {
            const parsedData = JSON.parse(rawData);
            return Array.isArray(parsedData) ? parsedData : [];
        } catch {
            return [];
        }
    }

    function writeCodes(codes) {
        window.localStorage.setItem(storageKey, JSON.stringify(codes));
    }

    function isAlphanumericCode(value) {
        return typeof value === "string" && /^[a-zA-Z0-9]+$/.test(value);
    }

    async function ensureJsBarcodeLoaded() {
        if (!window.JsBarcode) {
            throw new Error("No s'ha pogut inicialitzar la llibreria de codi de barres.");
        }
    }

    async function buildBarcodeDataUrl(numericCode) {
        await ensureJsBarcodeLoaded();
        const canvas = document.createElement("canvas");
        window.JsBarcode(canvas, numericCode, {
            format: "CODE128",
            displayValue: false,
            margin: 8,
            width: 2,
            height: 72
        });

        return canvas.toDataURL("image/png");
    }

    async function saveFromScan(numericCode, groupId) {
        if (!isAlphanumericCode(numericCode)) {
            throw new Error("Només es poden guardar codis alfanumèrics.");
        }

        const code = numericCode.trim();
        const codes = readCodes();
        if (codes.some(item => item.numericValue === code)) {
            if (groupId) {
                const existingCode = codes.find(item => item.numericValue === code);
                if (!existingCode.groupId) {
                    existingCode.groupId = groupId;
                    writeCodes(codes);
                }
            }
            return false;
        }

        const barcodeDataUrl = await buildBarcodeDataUrl(code);
        codes.unshift({
            numericValue: code,
            barcodeDataUrl,
            savedAt: new Date().toISOString(),
            ...(groupId ? { groupId } : {})
        });

        writeCodes(codes);
        return true;
    }

    function getCodes() {
        return readCodes();
    }

    function deleteCode(numericValue) {
        const codes = readCodes();
        const filteredCodes = codes.filter(item => item.numericValue !== numericValue);
        writeCodes(filteredCodes);
        return filteredCodes.length < codes.length;
    }

    function deleteAllCodes() {
        writeCodes([]);
    }

    return {
        saveFromScan,
        getCodes,
        deleteCode,
        deleteAllCodes,
        buildBarcodeDataUrl
    };
})();
