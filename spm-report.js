const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer");
const nodemailer = require("nodemailer");

// Settings
const FINAL_DOWNLOAD_DIR = path.resolve("./downloads");
const timestamp = Date.now();
const TEMP_RUN_DIR = path.resolve(`./downloads/run_${timestamp}`);

/* ---------------- DATE GENERATION ---------------- */
function getMonthDates() {
    const now = new Date();
    const startDateTime = new Date(now.getFullYear(), now.getMonth(), 1, 7, 0);
    const endDateTime = new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0);

    const formatDate = (date) => {
        const yyyy = date.getFullYear();
        const mm = String(date.getMonth() + 1).padStart(2, "0");
        const dd = String(date.getDate()).padStart(2, "0");
        const hh = String(date.getHours()).padStart(2, "0");
        const min = String(date.getMinutes()).padStart(2, "0");
        return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
    };

    return { 
        start: formatDate(startDateTime), 
        end: formatDate(endDateTime),
        fileSuffix: new Date().toISOString().split('T')[0] 
    };
}

/* ---------------- MAIN SCRIPT ---------------- */
(async () => {
    let browser;
    try {
        const dates = getMonthDates();
        console.log(`Target Range: ${dates.start} to ${dates.end}`);

        if (!fs.existsSync(FINAL_DOWNLOAD_DIR)) fs.mkdirSync(FINAL_DOWNLOAD_DIR);
        if (!fs.existsSync(TEMP_RUN_DIR)) fs.mkdirSync(TEMP_RUN_DIR, { recursive: true });

        browser = await puppeteer.launch({
            headless: false,
            defaultViewport: null,
            args: ["--no-sandbox", "--start-maximized"]
        });

        const page = await browser.newPage();

        // --- 1. DIALOG HANDLER (Auto-dismiss "Failed to fetch") ---
        page.on('dialog', async dialog => {
            const msg = dialog.message();
            console.log(`⚠️ Alert Detected: ${msg}`);
            if (msg.includes("Failed to fetch")) {
                console.log("👉 Dismissing error popup to allow retry...");
                await dialog.accept(); 
            } else {
                await dialog.dismiss();
            }
        });

        const client = await page.target().createCDPSession();
        await client.send("Page.setDownloadBehavior", {
            behavior: "allow",
            downloadPath: TEMP_RUN_DIR 
        });

        console.log("Opening Dashboard...");
        await page.goto("http://14.195.107.2:8082/", { waitUntil: "networkidle2" });

        console.log("Logging in...");
        await page.waitForSelector("#loginEmail");
        await page.type("#loginEmail", "Quality@kimbal.io", { delay: 50 });
        await page.type("#loginPassword", "Quality@1", { delay: 50 });
        await page.click("#signInBtn");
        await page.waitForSelector("#loginOverlay", { hidden: true });

        await page.waitForSelector("#startDateTime");
        await page.evaluate((dates) => {
            const s = document.querySelector("#startDateTime");
            const e = document.querySelector("#endDateTime");
            s.value = dates.start;
            e.value = dates.end;
            s.dispatchEvent(new Event('change', { bubbles: true }));
            e.dispatchEvent(new Event('change', { bubbles: true }));
        }, dates);

        // --- 2. RETRY LOOP FOR GENERATION ---
        let isProcessed = false;
        let attempts = 0;
        const maxAttempts = 3;

        while (!isProcessed && attempts < maxAttempts) {
            attempts++;
            console.log(`🚀 Generation Attempt ${attempts}/${maxAttempts}...`);
            await page.click("button[onclick='generateFromAPI()']");

            try {
                // Wait for loading to finish
                await page.waitForSelector("#loadingOverlay", { hidden: true, timeout: 120000 });
                
                // Final check: is the download button enabled?
                const isBtnEnabled = await page.waitForFunction(() => {
                    const btn = document.querySelector("#downloadExcelBtn");
                    return btn && !btn.disabled;
                }, { timeout: 10000 });

                if (isBtnEnabled) {
                    isProcessed = true;
                    console.log("✅ Data processed successfully.");
                }
            } catch (e) {
                console.log("❌ Attempt failed (likely popup appeared). Retrying in 10s...");
                await new Promise(r => setTimeout(r, 10000));
            }
        }

        if (!isProcessed) throw new Error("Could not generate data after 3 attempts.");

        console.log("Triggering Download...");
        await page.click("#downloadExcelBtn");

        const downloadedFilePath = await waitForDownload(TEMP_RUN_DIR);

        // --- 3. RENAME AND MOVE TO MAIN FOLDER ---
        const finalFileName = `SPM_Quality_Report_${dates.fileSuffix}_${timestamp}.xlsx`;
        const finalPath = path.join(FINAL_DOWNLOAD_DIR, finalFileName);
        
        fs.renameSync(downloadedFilePath, finalPath);
        console.log(`📂 File moved to: ${finalPath}`);

        // Cleanup temp run folder
        fs.rmdirSync(TEMP_RUN_DIR);

        await sendMail(finalPath);

    } catch (err) {
        console.error("Script Error:", err.message);
    } finally {
        if (browser) await browser.close();
    }
})();

/* ---------------- HELPERS ---------------- */

function waitForDownload(dir) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Download timeout")), 60000);
        const interval = setInterval(() => {
            const files = fs.readdirSync(dir);
            const file = files.find(f => f.endsWith(".xlsx") && !f.includes(".crdownload"));
            if (file) {
                clearTimeout(timeout);
                clearInterval(interval);
                resolve(path.join(dir, file));
            }
        }, 1000);
    });
}

async function sendMail(filePath) {
    const transporter = nodemailer.createTransport({
        service: "outlook",
        auth: {
            user: "your_email@company.com", 
            pass: "your_app_password" 
        }
    });

    await transporter.sendMail({
        from: "your_email@company.com",
        to: "recipient@company.com",
        subject: `Automated SPM Quality Report - ${path.basename(filePath)}`,
        text: "The monthly SPM analysis report is attached.",
        attachments: [{ filename: path.basename(filePath), path: filePath }]
    });
    console.log("✉️ Email Sent Successfully.");
}