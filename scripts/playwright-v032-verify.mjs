import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import zlib from 'node:zlib';

const requireFromHere = createRequire(import.meta.url);

async function loadPlaywright() {
  try {
    const mod = await import('playwright');
    if (mod && mod.chromium) {
      return mod;
    }
  } catch {
    // Fallback to global search paths when running in pre-provisioned container environments
  }
  const searchPaths = [
    process.cwd(),
    '/usr/local/share/bun-global/node_modules',
    '/usr/local/lib/node_modules',
    '/usr/lib/node_modules',
  ];
  const resolved = requireFromHere.resolve('playwright', { paths: searchPaths });
  return requireFromHere(resolved);
}

function resolveChromiumLaunchOptions(chromium) {
  try {
    const defaultExe = chromium.executablePath();
    if (defaultExe && fs.existsSync(defaultExe)) {
      return { headless: true };
    }
  } catch {
    // ignore and check fallback directories
  }

  const candidateRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    '/ms-playwright',
    path.join(process.env.HOME || '/root', '.cache', 'ms-playwright'),
  ].filter(Boolean);

  for (const rootDir of candidateRoots) {
    if (!fs.existsSync(rootDir)) continue;
    try {
      const entries = fs.readdirSync(rootDir);
      for (const entry of entries) {
        if (entry.startsWith('chromium_headless_shell')) {
          const shellPath = path.join(
            rootDir,
            entry,
            'chrome-headless-shell-linux64',
            'chrome-headless-shell'
          );
          if (fs.existsSync(shellPath)) {
            return { headless: true, executablePath: shellPath };
          }
        }
        if (entry.startsWith('chromium-')) {
          const chromePath = path.join(rootDir, entry, 'chrome-linux', 'chrome');
          if (fs.existsSync(chromePath)) {
            return { headless: true, executablePath: chromePath };
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return { headless: true };
}

function createValidPngBuffer(seedByte = 1) {
  const width = 4;
  const height = 4;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }

  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function makeChunk(typeStr, dataBuf) {
    const typeBuf = Buffer.from(typeStr, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(dataBuf.length, 0);
    const crcInput = Buffer.concat([typeBuf, dataBuf]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rawScanlines = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    rawScanlines[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 3;
      rawScanlines[px] = (seedByte * 37 + x * 19 + y * 13) & 0xff;
      rawScanlines[px + 1] = (seedByte * 59 + x * 23) & 0xff;
      rawScanlines[px + 2] = (seedByte * 83 + y * 29) & 0xff;
    }
  }

  const idatData = zlib.deflateSync(rawScanlines);
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idatData),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createValidMp4Buffer(seedByte = 1, byteLength = 2048) {
  const buf = Buffer.alloc(Math.max(64, byteLength));
  // ftyp box (24 bytes)
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 4, 'ascii');
  buf.write('isom', 8, 4, 'ascii');
  buf.writeUInt32BE(0x00000200, 12);
  buf.write('isom', 16, 4, 'ascii');
  buf.write('mp42', 20, 4, 'ascii');
  // mdat box
  buf.writeUInt32BE(buf.length - 24, 24);
  buf.write('mdat', 28, 4, 'ascii');
  for (let i = 32; i < buf.length; i++) {
    buf[i] = (seedByte * 31 + i * 17) & 0xff;
  }
  return buf;
}

function checkPortListening(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureDevServer(targetUrl) {
  if (await checkPortListening(targetUrl)) {
    return { child: null, startedByScript: false };
  }
  const viteBin = path.join(process.cwd(), 'node_modules', '.bin', 'vite');
  const child = spawn(viteBin, ['--port=3000', '--host=127.0.0.1'], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });

  for (let attempt = 0; attempt < 40; attempt++) {
    if (await checkPortListening(targetUrl)) {
      return { child, startedByScript: true };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill('SIGTERM');
  throw new Error(`无法启动本地开发服务器 ${targetUrl}`);
}

async function clickClearWorkspace(page) {
  const toolsBtn = page.locator('button', { hasText: '示例与工具' });
  await toolsBtn.click();
  const clearMenuItem = page.locator('button[role="menuitem"]', {
    hasText: '清空当前工作区...',
  });
  await clearMenuItem.waitFor({ state: 'visible', timeout: 5000 });
  await clearMenuItem.click();

  const confirmBtn = page.locator('button', { hasText: '确认清空' });
  if ((await confirmBtn.count()) > 0 && (await confirmBtn.isVisible())) {
    await confirmBtn.click();
  }
}

async function clickLoadCaseOne(page) {
  const toolsBtn = page.locator('button', { hasText: '示例与工具' });
  await toolsBtn.click();
  const caseOneItem = page.locator('button[role="menuitem"]', {
    hasText: '加载案例一：完整正常纠纷（虚构测试）',
  });
  await caseOneItem.waitFor({ state: 'visible', timeout: 5000 });
  await caseOneItem.click();
}

async function runE2eVerification() {
  const targetUrl = 'http://127.0.0.1:3000';
  const tmpDir = fs.mkdtempSync('/tmp/v033-playwright-e2e-');
  const filePng1 = path.join(tmpDir, 'pack_photo_1.png');
  const filePng2 = path.join(tmpDir, 'pack_photo_2.png');
  const fileVideo1 = path.join(tmpDir, 'pack_video_1.mp4');
  const fileVideo2 = path.join(tmpDir, 'pack_video_2.mp4');
  const fileSlow1 = path.join(tmpDir, 'slow_ghost_1.png');
  const fileSlow2 = path.join(tmpDir, 'slow_ghost_2.png');
  const fileFreshAfterClear = path.join(tmpDir, 'fresh_after_clear.png');

  fs.writeFileSync(filePng1, createValidPngBuffer(11));
  fs.writeFileSync(filePng2, createValidPngBuffer(22));
  fs.writeFileSync(fileVideo1, createValidMp4Buffer(33, 4096));
  fs.writeFileSync(fileVideo2, createValidMp4Buffer(44, 4096));
  fs.writeFileSync(fileSlow1, createValidPngBuffer(55));
  fs.writeFileSync(fileSlow2, createValidPngBuffer(66));
  fs.writeFileSync(fileFreshAfterClear, createValidPngBuffer(77));

  console.log('========================================================================');
  console.log('  电商售后举证资料整理器 V0.3.3 — Playwright 真实无头浏览器 E2E 验证');
  console.log('========================================================================');

  const serverHandle = await ensureDevServer(targetUrl);
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch(resolveChromiumLaunchOptions(chromium));

  const consoleErrors = [];
  const pageErrors = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
    });

    await page.goto(targetUrl, { waitUntil: 'networkidle' });
    const titleText = await page.title();
    assert.equal(
      titleText,
      '电商售后举证资料整理器 V0.3.3（纯本地离线版）',
      `页面标题必须为 V0.3.3，实际为：${titleText}`
    );
    console.log(`[INIT] 页面加载完成 | title="${titleText}"`);

    const exportBtn = page.locator('button', {
      hasText: '打包导出无损举证资料包 (.ZIP)',
    });

    // =========================================================================
    // 前置基线核查：少件争议提示卡持久化关闭 + MISSING_EVIDENCE_TAG 阻断弹窗 + 多批并发编号 001..004
    // =========================================================================
    await page.fill(
      '#input-dispute-type-custom',
      '淘宝/天猫 - 收到商品少件/数量不符'
    );
    const shortageHintCard = page.locator('#shortage-evidence-hint-card');
    await shortageHintCard.waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#btn-dismiss-shortage-hint').click();
    await shortageHintCard.waitFor({ state: 'hidden', timeout: 5000 });
    const dismissedFlag = await page.evaluate(() =>
      window.localStorage.getItem('DISMISSED_HINT_SHORTAGE_V0_3')
    );
    assert.equal(dismissedFlag, 'true');

    await page.fill('#input-case-id', 'CASE-20260506-E2E-BLOCK');
    await page.fill(
      '#textarea-core-facts',
      '买家签收后反馈少发一件配件，仓库核对监控显示打包齐备。'
    );
    await page.setInputFiles('#file-upload-input', [filePng1]);
    await page.locator('select[id^="tag-"]').first().waitFor({ state: 'visible', timeout: 5000 });
    await exportBtn.click();
    const modalTitle = page.locator('#modal-export-confirm-title', {
      hasText: '⛔ 存在阻断性错误 — 需修正后方可导出',
    });
    await modalTitle.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(
      await page.locator('button', { hasText: '知情并继续导出 ZIP' }).count(),
      0,
      '存在阻断性错误时弹窗中严禁渲染【知情并继续导出 ZIP】绕过按钮'
    );
    await page.locator('button', { hasText: '返回定位并修正错误' }).click();
    await modalTitle.waitFor({ state: 'hidden', timeout: 5000 });

    await clickClearWorkspace(page);
    await page
      .locator('text=暂无举证凭证文件（支持图片与视频混合整理）')
      .waitFor({ state: 'visible', timeout: 5000 });
    await Promise.all([
      page.setInputFiles('#file-upload-input', [filePng1, filePng2]),
      page.setInputFiles('#file-upload-input', [fileVideo1, fileVideo2]),
    ]);
    await page.waitForFunction(
      () => document.querySelectorAll('input[id^="code-"]').length === 4,
      null,
      { timeout: 8000 }
    );
    const concurrentCodes = await page.evaluate(() =>
      Array.from(document.querySelectorAll('input[id^="code-"]')).map(
        (el) => el.value
      )
    );
    assert.deepEqual(concurrentCodes, ['001', '002', '003', '004']);
    console.log(
      `[BASE] 前置基线核查通过：少件争议提示卡持久化隐藏、MISSING_EVIDENCE_TAG 硬拦截弹窗与多批次并发编号 ${JSON.stringify(concurrentCodes)} 正常`
    );

    // =========================================================================
    // 场景 1：上传文件过程中清空工作区，旧上传不得重新出现（P1-03 竞态防护）
    // =========================================================================
    await clickClearWorkspace(page);
    await page
      .locator('text=暂无举证凭证文件（支持图片与视频混合整理）')
      .waitFor({ state: 'visible', timeout: 5000 });

    await page.evaluate(() => {
      const origDigest = window.crypto.subtle.digest.bind(window.crypto.subtle);
      window.__slowDigestActive = true;
      window.__slowDigestDelayMs = 350;
      window.crypto.subtle.digest = async (...args) => {
        if (window.__slowDigestActive) {
          await new Promise((r) =>
            setTimeout(r, window.__slowDigestDelayMs || 350)
          );
        }
        return origDigest(...args);
      };
    });

    // 触发慢速上传（不等待完成，60ms 后立即点击清空工作区并上传新文件）
    await page.setInputFiles('#file-upload-input', [fileSlow1, fileSlow2]);
    await page.waitForTimeout(60);

    await clickClearWorkspace(page);

    await page.evaluate(() => {
      window.__slowDigestActive = false;
    });
    await page.setInputFiles('#file-upload-input', [fileFreshAfterClear]);

    // 等待 650ms，确保后台慢速在途上传任务彻底结束
    await page.waitForTimeout(650);

    const postClearState = await page.evaluate(() => {
      const codeInputs = Array.from(
        document.querySelectorAll('input[id^="code-"]')
      ).map((el) => el.value);
      const titleInputs = Array.from(
        document.querySelectorAll('input[id^="title-"]')
      ).map((el) => el.value);
      return { codeInputs, titleInputs };
    });

    assert.equal(
      postClearState.codeInputs.length,
      1,
      `清空工作区后旧在途上传严禁重新出现，工作区应仅有新上传的 1 份凭证，实际为：${JSON.stringify(postClearState)}`
    );
    assert.deepEqual(
      postClearState.codeInputs,
      ['001'],
      '清空工作区后新上传的第 1 份凭证编号必须从 001 开始'
    );
    assert.deepEqual(postClearState.titleInputs, ['fresh_after_clear']);
    console.log(
      `[PASS] 场景 1：上传文件过程中清空工作区，旧上传零复活且新上传编号从 ${JSON.stringify(postClearState.codeInputs)} 正常开始`
    );

    // =========================================================================
    // 场景 2：普通浏览器（无 showSaveFilePicker）下超过 200MiB 的 Blob 导出超限阻断提示（P1-02）
    // =========================================================================
    await clickLoadCaseOne(page);
    await page.waitForFunction(
      () => document.querySelectorAll('input[id^="code-"]').length === 3,
      null,
      { timeout: 8000 }
    );

    // 模拟普通浏览器环境（无 window.showSaveFilePicker），并通过伪造单文件 File.prototype.size 将总大小提升至 210MiB
    await page.evaluate(() => {
      delete window.showSaveFilePicker;
      window.__e2eBlobAnchorClicked = false;
      const origCreateElement = document.createElement.bind(document);
      document.createElement = function (tagName, options) {
        const el = origCreateElement(tagName, options);
        if (String(tagName).toLowerCase() === 'a') {
          el.click = function () {
            window.__e2eBlobAnchorClicked = true;
          };
        }
        return el;
      };
      window.__origFileSizeDescriptor = Object.getOwnPropertyDescriptor(
        Blob.prototype,
        'size'
      );
      Object.defineProperty(File.prototype, 'size', {
        configurable: true,
        get() {
          return 70 * 1024 * 1024; // 3 份凭证合计 210 MiB (> 200 MiB)
        },
      });
    });

    await exportBtn.click();

    const overLimitAlert = page.locator('[role="alert"]', {
      hasText:
        '当前浏览器不支持流式直写，普通内存导出模式单次仅支持不超过 200MiB 的证据资料',
    });
    await overLimitAlert.waitFor({ state: 'visible', timeout: 5000 });

    const p102Check = await page.evaluate(() => {
      const alertText =
        document.querySelector('[role="alert"]')?.textContent || '';
      const blobAnchorClicked = window.__e2eBlobAnchorClicked;
      // 恢复 File.prototype.size
      delete File.prototype.size;
      return { alertText, blobAnchorClicked };
    });

    assert.ok(
      p102Check.alertText.includes(
        '当前浏览器不支持流式直写，普通内存导出模式单次仅支持不超过 200MiB 的证据资料'
      ),
      `必须显示超过 200MiB 的内存导出超限阻断提示，实际为：${p102Check.alertText}`
    );
    assert.equal(
      p102Check.blobAnchorClicked,
      false,
      '超过 200MiB 阻断时严禁触发 <a download> 内存下载'
    );
    console.log(
      `[PASS] 场景 2：普通浏览器（无 showSaveFilePicker）下超过 200MiB 的 Blob 导出超限阻断提示验证通过`
    );

    // =========================================================================
    // 场景 3：支持 showSaveFilePicker 时流式导出成功
    // =========================================================================
    await page.evaluate(() => {
      window.__e2eStreamChunks = 0;
      window.__e2eStreamBytes = 0;
      window.__e2eStreamClosed = false;
      window.__e2eStreamAborted = false;

      window.showSaveFilePicker = async () => ({
        createWritable: async () => ({
          write: async (chunk) => {
            window.__e2eStreamChunks += 1;
            window.__e2eStreamBytes += chunk?.byteLength || chunk?.length || 0;
          },
          close: async () => {
            window.__e2eStreamClosed = true;
          },
          abort: async () => {
            window.__e2eStreamAborted = true;
          },
        }),
      });
    });

    await exportBtn.click();

    await page
      .locator('text=已成功在本地生成并导出（流式直写磁盘）')
      .waitFor({ state: 'visible', timeout: 8000 });

    const streamSuccessCheck = await page.evaluate(() => ({
      chunks: window.__e2eStreamChunks,
      bytes: window.__e2eStreamBytes,
      closed: window.__e2eStreamClosed,
      aborted: window.__e2eStreamAborted,
    }));

    assert.ok(
      streamSuccessCheck.chunks > 0 && streamSuccessCheck.bytes > 500,
      `流式导出成功时必须分块写入非空 ZIP 字节流，实际为：${JSON.stringify(streamSuccessCheck)}`
    );
    assert.equal(
      streamSuccessCheck.closed,
      true,
      '流式导出成功时必须调用 writable.close()'
    );
    assert.equal(streamSuccessCheck.aborted, false);
    console.log(
      `[PASS] 场景 3：支持 showSaveFilePicker 时流式导出成功验证通过 | chunks=${streamSuccessCheck.chunks} | bytes=${streamSuccessCheck.bytes} | closed=${streamSuccessCheck.closed}`
    );

    // =========================================================================
    // 场景 4：流式导出失败（如 write() 抛错）时，不回退 Blob 且原始工作区仍然完整（P1-01 & B-01）
    // =========================================================================
    await page.evaluate(() => {
      window.__e2eWriteCalls = 0;
      window.__e2eAbortCalled = false;
      window.__e2eAnchorDownloadTriggered = false;

      window.showSaveFilePicker = async () => ({
        createWritable: async () => ({
          write: async () => {
            window.__e2eWriteCalls += 1;
            if (window.__e2eWriteCalls >= 2) {
              throw new Error('模拟磁盘空间不足 (ENOSPC)');
            }
          },
          close: async () => {},
          abort: async () => {
            window.__e2eAbortCalled = true;
          },
        }),
      });
    });

    await exportBtn.click();

    const exportErrorAlert = page.locator('[role="alert"]', {
      hasText: '流式导出写入磁盘失败：模拟磁盘空间不足 (ENOSPC)',
    });
    await exportErrorAlert.waitFor({ state: 'visible', timeout: 5000 });

    const p101Check = await page.evaluate(() => ({
      writeCalls: window.__e2eWriteCalls,
      abortCalled: window.__e2eAbortCalled,
      anchorDownloadTriggered: window.__e2eAnchorDownloadTriggered,
      caseIdValue: document.querySelector('#input-case-id')?.value || '',
      evidenceCount: document.querySelectorAll('input[id^="code-"]').length,
    }));

    assert.equal(
      p101Check.abortCalled,
      true,
      '流式写入失败时必须自动调用 writable.abort() 清理半成品文件'
    );
    assert.equal(
      p101Check.anchorDownloadTriggered,
      false,
      '流式写入失败时严禁静默回退调用内存 Blob <a download> 下载'
    );
    assert.equal(
      p101Check.caseIdValue,
      '[虚构测试案例]案例测试-202601',
      '流式导出失败后工作区已录入的案件编号必须 100% 保留'
    );
    assert.equal(
      p101Check.evidenceCount,
      3,
      '流式导出失败后工作区已上传的 3 份证据必须 100% 保留'
    );
    console.log(
      `[PASS] 场景 4：流式导出失败（write() 抛错）时不回退 Blob 且原始工作区完整保留验证通过 | abortCalled=${p101Check.abortCalled} | fallbackBlob=${p101Check.anchorDownloadTriggered} | preservedItems=${p101Check.evidenceCount}`
    );

    // =========================================================================
    // 场景 5：页面刷新后，未清空的 IndexedDB 草稿正常恢复
    // =========================================================================
    await page.waitForTimeout(750);
    await page.reload({ waitUntil: 'networkidle' });

    await page
      .locator('text=已从浏览器本地存储恢复上次未导出的草稿')
      .waitFor({ state: 'visible', timeout: 8000 });

    const restoredDraftState = await page.evaluate(() => ({
      caseIdValue: document.querySelector('#input-case-id')?.value || '',
      orderIdValue: document.querySelector('#input-order-id')?.value || '',
      codes: Array.from(document.querySelectorAll('input[id^="code-"]')).map(
        (el) => el.value
      ),
      titles: Array.from(document.querySelectorAll('input[id^="title-"]')).map(
        (el) => el.value
      ),
    }));

    assert.equal(
      restoredDraftState.caseIdValue,
      '[虚构测试案例]案例测试-202601',
      '页面刷新后 IndexedDB 草稿中的案件编号必须完整恢复'
    );
    assert.deepEqual(
      restoredDraftState.codes,
      ['001', '002', '003'],
      '页面刷新后 IndexedDB 草稿中的 3 份凭证编号必须完整恢复'
    );
    assert.equal(
      restoredDraftState.titles.length,
      3,
      '页面刷新后 IndexedDB 草稿中的 3 份凭证标题必须完整恢复'
    );
    console.log(
      `[PASS] 场景 5：页面刷新后未清空的 IndexedDB 草稿正常恢复验证通过 | caseId="${restoredDraftState.caseIdValue}" | codes=${JSON.stringify(restoredDraftState.codes)}`
    );

    // =========================================================================
    // 场景 6（B-02 专项）：真实浏览器 UI 手动修改证据编号与在途上传竞态测试
    // =========================================================================
    await clickClearWorkspace(page);
    await page
      .locator('text=暂无举证凭证文件（支持图片与视频混合整理）')
      .waitFor({ state: 'visible', timeout: 5000 });

    // 重新挂载慢速哈希钩子（因场景 5 刷新了页面）
    await page.evaluate(() => {
      const origDigest = window.crypto.subtle.digest.bind(window.crypto.subtle);
      window.__slowDigestActive = false;
      window.__slowDigestDelayMs = 400;
      window.crypto.subtle.digest = async (...args) => {
        if (window.__slowDigestActive) {
          await new Promise((r) =>
            setTimeout(r, window.__slowDigestDelayMs || 400)
          );
        }
        return origDigest(...args);
      };
    });

    // 1. 先上传第 1 张图片 pack_photo_1.png，此时界面上第 1 张凭证编号输入框的值为 '001'
    await page.setInputFiles('#file-upload-input', [filePng1]);
    const firstCodeInput = page.locator('input[id^="code-"]').first();
    await firstCodeInput.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await firstCodeInput.inputValue(), '001');

    // 2. 开启慢速哈希钩子（window.__slowDigestActive = true，延迟 400ms），触发第 2 张图片（slow_ghost_1.png）上传（此时在途任务预分配 '002'）
    await page.evaluate(() => {
      window.__slowDigestActive = true;
      window.__slowDigestDelayMs = 400;
    });
    await page.setInputFiles('#file-upload-input', [fileSlow1]);

    // 3. 等待 60ms（趁第 2 张图片仍在异步计算哈希途中），在真实浏览器 UI 中定位第 1 张凭证的编号输入框，将其值手动修改为 '002'！
    await page.waitForTimeout(60);
    await firstCodeInput.fill('002');

    // 4. 关闭慢速钩子（window.__slowDigestActive = false），并立即再上传 1 张新图片（fresh_after_clear.png）
    await page.evaluate(() => {
      window.__slowDigestActive = false;
    });
    await page.setInputFiles('#file-upload-input', [fileFreshAfterClear]);

    // 5. 等待 650ms 让所有异步任务彻底结束，读取页面上所有 input[id^="code-"] 和 input[id^="title-"]
    await page.waitForTimeout(650);

    const scenario6State = await page.evaluate(() => {
      const codes = Array.from(
        document.querySelectorAll('input[id^="code-"]')
      ).map((el) => el.value);
      const titles = Array.from(
        document.querySelectorAll('input[id^="title-"]')
      ).map((el) => el.value);
      return { codes, titles };
    });

    assert.equal(
      scenario6State.titles.includes('slow_ghost_1'),
      false,
      `旧在途任务（slow_ghost_1）必须已被作废丢弃，严禁出现在页面上，实际 titles=${JSON.stringify(scenario6State.titles)}`
    );
    assert.deepEqual(
      scenario6State.titles,
      ['pack_photo_1', 'fresh_after_clear'],
      '页面上应仅有手动改号的第 1 张图片与改号后新上传的图片'
    );
    assert.deepEqual(
      scenario6State.codes,
      ['002', '003'],
      `第 1 张凭证保留手动修改后的 '002'，随后新上传的图片必须分配 '003'（零重复冲突），实际 codes=${JSON.stringify(scenario6State.codes)}`
    );
    const dupCodeErrorCount = await page
      .locator('text=存在重复的证据编号')
      .count();
    assert.equal(dupCodeErrorCount, 0, '手动改号与在途上传竞态后严禁出现重复编号冲突');
    console.log(
      `[PASS] 场景 6（B-02 专项）：真实 UI 手动修改证据编号（001->002）与在途上传竞态测试通过 | titles=${JSON.stringify(scenario6State.titles)} | codes=${JSON.stringify(scenario6State.codes)}`
    );

    assert.equal(
      consoleErrors.length,
      0,
      `浏览器 Console 不应存在未捕获错误，实际为：${JSON.stringify(consoleErrors)}`
    );
    assert.equal(
      pageErrors.length,
      0,
      `页面不应存在未捕获 PageError，实际为：${JSON.stringify(pageErrors)}`
    );

    console.log('========================================================================');
    console.log(
      '  ALL 6 PLAYWRIGHT E2E SCENARIOS PASSED (0 console errors, 0 page errors)'
    );
    console.log('========================================================================');
  } finally {
    await browser.close();
    if (serverHandle.startedByScript && serverHandle.child) {
      serverHandle.child.kill('SIGTERM');
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

runE2eVerification().catch((err) => {
  console.error('[FAIL] Playwright E2E 验证失败：', err);
  process.exit(1);
});
