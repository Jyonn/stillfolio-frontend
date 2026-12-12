import './style.css';
import './workspace.css';
import './sermo.css';
import {startSermoLogin} from './sermo-login.js';
import { debugLog, debugError } from './debug-log.js';
import { createPhotoPreview as createPreview, independentPhotoFile, isHeic } from './photo-file.js';
import { parseExif } from './exif.js';
import { createCollection, loadAsset, loadAssets, loadCollections, loadPhotos, localRepositories, photoId, removeAsset, removePhoto, removePhotos, saveAsset, saveCollections, savePhoto } from './repositories/local.js';
import { cloudAccountRepository } from './repositories/cloud.js';
import { cloudSyncRepository } from './repositories/sync.js';
import { publishAlbum, restoreAlbumCopy } from './repositories/publication.js';
import { applyCropVariables, applyInlineCrop, clearCropVariables, cropLayout, needsCrop, normalizeCrop } from './crop-layout.js';
import { createWindowedCarousel } from './carousel.js';
import { createPhotoSorter } from './photo-sorter.js';
import { applyPhotoOrder } from './photo-order.js';
import { cloneDisplaySettings, DEFAULT_DISPLAY_SETTINGS, PROPERTY_LABELS, SLOT_KEYS, slotData } from './display-settings.js';
import brandLogoUrl from './assets/stillfolio-logo.svg?url';
import QRCode from 'qrcode';
import { createReadonlyCanvas, layoutReadonlyCanvas } from './readonly-canvas.js';
import { logoMarkup, prepareShareQr, shareQrUrl } from './logo-display.js';

const logoUrl = brandLogoUrl;

const app = document.querySelector('#app');
let photos = [];
window.stillfolioInspectPhotos = async () => {
  const entries = photos.map(item => ({file: item.file, url: item.url}));
  const images = [...document.querySelectorAll('img')];
  debugLog('缓存检测开始', {total: entries.length});
  const timed = async task => {
    let timer;
    try { return await Promise.race([task, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('检测等待超过5秒')), 5000); })]); }
    finally { clearTimeout(timer); }
  };
  for (let index = 0; index < entries.length; index++) {
    const item = entries[index];
    const result = {number: index + 1};
    try {
      const data = await timed(item.file.arrayBuffer());
      result.originalBytes = data.byteLength;
    } catch (error) { result.originalError = debugError(error); }
    try {
      const response = await fetch(item.url);
      if (!response.ok) throw new Error(`显示地址读取 HTTP ${response.status}`);
      const data = await timed(response.arrayBuffer());
      result.displayBytes = data.byteLength;
    } catch (error) { result.displayError = debugError(error); }
    const image = images.find(image => image.src === item.url && image.complete && image.naturalWidth > 0);
    if (image) {
      try {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 4096 / Math.max(image.naturalWidth, image.naturalHeight));
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await timed(new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .92)));
        if (!blob) throw new Error('无法编码画布像素');
        result.decodedPixels = {originalWidth: image.naturalWidth, originalHeight: image.naturalHeight, width: canvas.width, height: canvas.height, bytes: blob.size};
        canvas.width = canvas.height = 1;
      } catch (error) { result.pixelError = debugError(error); }
    } else { result.decodedPixels = '当前未驻留已解码图片'; }
    debugLog('图片恢复来源检测', result);
  }
  debugLog('缓存检测完成', {total: entries.length, modifiedPhotos: 0});
};
let current = 0;
let archiveLoadRevision = 0;
let collectionCoverRevision = 0;
const collectionCovers = new Map();
let collectionStats = new Map();

function cloudIconMarkup() {
  return `<svg class="sync-cloud-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.2 18h10.1a4.2 4.2 0 0 0 .7-8.3A6.1 6.1 0 0 0 6.5 8.2 4.9 4.9 0 0 0 7.2 18Z"/></svg>
    <svg class="sync-spinner-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.35-5.65"/><path d="M17 3.8h3.2V7"/></svg>`;
}

app.innerHTML = `
  <main class="shell">
    <section class="mobile-library" aria-label="作品集首页">
      <header class="mobile-library-header">
        <a href="/" aria-label="留幅 STILLFOLIO 首页"><img src="${brandLogoUrl}" alt="留幅 STILLFOLIO"></a>
        <div class="mobile-account-controls">
          <button class="global-sync global-sync-mobile" type="button" aria-label="查看云端副本" title="云端副本" aria-expanded="false">${cloudIconMarkup()}</button>
          <button class="mobile-user-profile user-profile-trigger" type="button" aria-label="打开用户设置">
            <span class="mobile-user-menu user-avatar avatar-sprite" aria-hidden="true"></span>
            <span class="user-profile-copy"><strong class="profile-nickname">留幅用户</strong><small class="profile-tier">本机工作区</small></span>
          </button>
        </div>
      </header>
      <div class="mobile-library-title">
        <div><h1>我的作品集</h1><p class="library-count"></p></div>
        <button class="mobile-collection-new" type="button">＋ 新建</button>
      </div>
      <label class="library-search"><span class="visually-hidden">搜索作品集</span><input type="search" data-album-search placeholder="搜索作品集"></label>
      <div class="mobile-collection-list" aria-label="作品集"></div>
    </section>
    <section class="artboard-wrap" aria-label="照片画布">
      <button class="mobile-library-back" type="button" aria-label="返回作品集" title="返回作品集"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 5-7 7 7 7"/></svg></button>
      <header class="workspace-heading">
        <div class="workspace-title-row"><button class="collection-settings-trigger" type="button" aria-label="作品集设置" title="作品集设置"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.86 2.86-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21H9.55v-.09A1.7 1.7 0 0 0 8.5 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.86-2.86.06-.06A1.7 1.7 0 0 0 4.1 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H2.3V9.55h.09A1.7 1.7 0 0 0 4.1 8.5a1.7 1.7 0 0 0-.34-1.88l-.06-.06L6.56 3.7l.06.06A1.7 1.7 0 0 0 8.5 4.1a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V2.3h4.05v.09A1.7 1.7 0 0 0 15 4.1a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.86 2.86-.06.06A1.7 1.7 0 0 0 19.4 8.5a1.7 1.7 0 0 0 .6 1 1.7 1.7 0 0 0 1.1.4h.1v4.05h-.09A1.7 1.7 0 0 0 19.4 15Z"/></svg></button><h1 class="workspace-collection-name">光抵达的地方</h1></div>
      </header>
      <div class="carousel-viewport">
        <div class="carousel-track">
          <div class="carousel-slide active-slide">
            <div class="artboard-frame">
              <article class="artboard is-empty">
                <div class="technical">
                  <div class="display-slot technical-item slot-top-left"></div>
                  <div class="display-slot technical-item technical-settings slot-top-right"></div>
                </div>
                <div class="photo-stage">
                  <img class="photo" alt="当前照片" draggable="false" />
                  <span class="crop-hint" hidden>上下拖动调整取景</span>
                  <button class="empty" type="button" aria-label="导入本地照片">
                    <span class="empty-inner"><span class="empty-mark" aria-hidden="true">＋</span><strong>导入照片</strong><small>选择或拖入 JPEG、PNG、WebP、HEIC</small></span>
                  </button>
                </div>
                <div class="caption">
                  <p class="place">选择一张照片</p>
                  <p class="coordinates">照片不会离开你的设备</p>
                </div>
                <div class="display-slot corner-slot slot-bottom-left">PHOTO ARCHIVE</div>
                <div class="display-slot corner-slot slot-bottom-right"></div>
              </article>
            </div>
          </div>
        </div>
      </div>
      <button class="delete-current canvas-delete" type="button" aria-label="关闭并删除当前照片" title="删除当前照片" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
        <span class="delete-confirm-label">确认删除</span>
      </button>
      <button class="canvas-lock" type="button" aria-label="锁定画布" title="锁定画布" disabled>
        <svg class="lock-open-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 10V7a4 4 0 0 1 7.5-2M6 10h12v10H6z"/></svg>
        <svg class="lock-closed-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 10V7a4 4 0 0 1 8 0v3M6 10h12v10H6z"/></svg>
      </button>
      <button class="crop-mode-control" type="button" aria-label="切换为扩展背景" title="切换为扩展背景" hidden>
        <svg class="crop-window-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7V5h2M17 5h2v2M19 17v2h-2M7 19H5v-2M8 8h8v8H8z"/></svg>
        <svg class="crop-expanded-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5H5v4M15 5h4v4M19 15v4h-4M9 19H5v-4M8 8h8v8H8z"/></svg>
      </button>
      <button class="canvas-info" type="button" aria-label="查看照片信息" title="查看照片信息" aria-expanded="false" disabled>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 10v6M12 7.5h.01"/></svg>
      </button>
      <aside class="canvas-info-panel" aria-hidden="true" aria-label="照片信息">
        <header><span>照片信息</span><button class="canvas-info-close" type="button" aria-label="关闭照片信息">×</button></header>
        <div class="meta"></div>
      </aside>
      <div class="photo-browser" hidden>
        <div class="photo-browser-label">
          <button type="button" class="photo-prev" aria-label="上一张">←</button>
          <output class="photo-position" aria-live="polite"></output>
          <button type="button" class="photo-next" aria-label="下一张">→</button>
        </div>
        <nav class="folio-nav" aria-label="切换照片"></nav>
      </div>
    </section>
    <aside class="canvas-sync-panel" aria-hidden="true" aria-label="云端副本">
        <header><span>云端副本</span><button class="canvas-sync-close" type="button" aria-label="关闭同步状态">×</button></header>
        <div class="sync-status-body"></div>
    </aside>
    <aside class="panel">
      <div class="panel-topline">
        <a class="product-brand" href="/" aria-label="留幅 STILLFOLIO 首页"><img src="${brandLogoUrl}" alt="留幅 STILLFOLIO"></a>
      </div>
      <div class="actions" role="group" aria-label="作品集操作">
        <button class="select icon-button" type="button" aria-label="选择照片" title="选择照片">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h10v12H4zM6.5 15l2.8-3 2.1 2 2.6-3M8 9.5h.01M18 5v6M15 8h6"/></svg><span class="action-label">导入</span>
        </button>
        <button class="customize icon-button secondary-icon" type="button" aria-label="自定义展示" title="自定义展示">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2m4 0h10M14 4v6M10 14v6"/></svg><span class="action-label">排版</span>
        </button>
        <button class="collection-sort icon-button secondary-icon" type="button" aria-label="照片排序" title="照片排序" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h5v5H4zM15 4h5v5h-5zM4 15h5v5H4zM15 15h5v5h-5zM11 6h2m-1-1 1 1-1 1M13 18h-2m1-1-1 1 1 1"/></svg><span class="action-label">排序</span>
        </button>
        <button class="collection-share icon-button secondary-icon" type="button" aria-label="分享当前作品集" title="分享当前作品集" aria-expanded="false">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="7" cy="12" r="2.2"/><circle cx="17" cy="6" r="2.2"/><circle cx="17" cy="18" r="2.2"/><path d="m9 11 6-3.7M9 13l6 3.7"/></svg><span class="action-label">分享</span>
        </button>
        <div class="export-split">
          <button class="export-run" type="button" aria-label="导出照片" title="导出照片" aria-haspopup="menu" aria-expanded="false" disabled>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12m0 0 4.5-4.5M12 16l-4.5-4.5M5 20h14"/></svg><span class="action-label">导出</span>
          </button>
          <div class="export-menu" role="menu" aria-hidden="true">
            <button class="export-option" type="button" role="menuitem" data-export="current"><span>当前照片</span><small>PNG</small></button>
            <button class="export-option" type="button" role="menuitem" data-export="all"><span>全部照片</span><small>ZIP</small></button>
          </div>
        </div>
      </div>
      <div class="library-rail-title"><h2>我的作品集</h2><button class="collection-new" type="button" aria-label="新建作品集" title="新建作品集">＋</button></div>
      <label class="library-search"><span class="visually-hidden">搜索作品集</span><input type="search" data-album-search placeholder="搜索作品集"></label>
      <div class="collection-list" aria-label="作品集"></div>
      <div class="rail-account-row">
        <button class="rail-user user-profile-trigger" type="button" aria-label="打开用户设置">
          <span class="user-menu user-avatar avatar-sprite" aria-hidden="true"></span>
          <span class="rail-user-copy"><strong class="profile-nickname">留幅用户</strong><small class="profile-tier">本机工作区</small></span>
        </button>
        <button class="global-sync global-sync-rail" type="button" aria-label="查看云端副本" title="云端副本" aria-expanded="false">${cloudIconMarkup()}</button>
      </div>
      <input class="picker" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple hidden />
    </aside>
    <p class="workspace-status" role="status" aria-live="polite" hidden></p>
  </main>
  <div class="collection-modal" aria-hidden="true">
    <div class="collection-modal-backdrop"></div>
    <section class="collection-dialog" role="dialog" aria-modal="true" aria-labelledby="collection-dialog-title">

      <h2 id="collection-dialog-title">新建作品集</h2>
      <form class="collection-form">
        <label for="collection-input">作品集名称</label>
        <input class="collection-input" id="collection-input" type="text" maxlength="40" autocomplete="off" placeholder="例如：光抵达的地方" aria-label="作品集名称">
        <details class="collection-description-disclosure"><summary>添加作品集说明（可选）</summary><label for="collection-description">作品集说明</label><textarea id="collection-description" maxlength="2000" rows="3" placeholder="记录这组照片的故事"></textarea></details>
        <div><button class="collection-form-cancel" type="button">取消</button><button class="collection-form-save" type="submit">创建</button></div>
      </form>
    </section>
  </div>
  <div class="collection-settings-modal" aria-hidden="true">
    <div class="collection-settings-backdrop"></div>
    <section class="collection-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="collection-settings-title">
      <header><div><h2 id="collection-settings-title">作品集设置</h2></div><button class="collection-settings-close" type="button" aria-label="关闭作品集设置">×</button></header>
      <div class="collection-settings-actions">
        <button class="collection-set-cover" type="button"><span>将当前照片设为封面</span></button>
        <button class="collection-rename-action" type="button"><span>作品集信息</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></button>
        <button class="collection-delete-action" type="button"><span>删除作品集</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></button>
      </div>
      <form class="collection-information" hidden>
        <button class="user-panel-back collection-information-back" type="button">〈 返回</button>
        <label for="collection-information-name">作品集名称</label><input id="collection-information-name" maxlength="40" required autocomplete="off">
        <label for="collection-information-description">作品集说明（可选）</label><textarea id="collection-information-description" maxlength="2000" rows="4"></textarea>
        <div class="collection-information-footer"><button class="primary" type="submit">保存</button></div>
      </form>
    </section>
  </div>
  <div class="collection-delete-modal" aria-hidden="true">
    <div class="collection-delete-backdrop"></div>
    <section class="delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="collection-delete-title" aria-describedby="collection-delete-copy">

      <h2 id="collection-delete-title">删除这个作品集？</h2>
      <p id="collection-delete-copy">作品集中的照片、编辑信息与候选库都会被删除，此操作无法撤销。</p>
      <div class="delete-dialog-actions"><button class="collection-delete-cancel" type="button">取消</button><button class="collection-delete-confirm" type="button">确认删除</button></div>
    </section>
  </div>
  <div class="display-modal" aria-hidden="true">
    <div class="display-modal-backdrop"></div>
    <section class="display-dialog" role="dialog" aria-modal="true" aria-labelledby="display-dialog-title">
      <header class="display-dialog-header">
        <div><h2 id="display-dialog-title">相册排版</h2></div>
        <button class="display-modal-close" type="button" aria-label="关闭"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </header>
      <div class="layout-body">
        <figure class="layout-preview" aria-label="导出预览" hidden>
          <div class="layout-preview-canvas"></div>
          <figcaption>导出预览</figcaption>
        </figure>
        <div class="layout-settings">
          <section class="layout-presets" aria-label="排版模板">
            <h3>排版模板</h3>
            <div><button type="button" data-layout-preset="classic">拍摄参数</button><button type="button" data-layout-preset="clean">纯照片</button><button type="button" data-layout-preset="story">带拍摄日期</button></div>
          </section>
          <div class="display-settings-list"></div>
        </div>
      </div>
      <footer class="display-dialog-footer">
        <button class="display-cancel" type="button">取消</button>
        <button class="display-apply" type="button">应用排版</button>
      </footer>
    </section>
  </div>
  <div class="user-modal" aria-hidden="true">
    <div class="user-modal-backdrop"></div>
    <section class="user-dialog" role="dialog" aria-modal="true" aria-labelledby="user-dialog-title">
      <header class="display-dialog-header">
        <div><h2 id="user-dialog-title">用户设置</h2></div>
        <button class="user-modal-close display-modal-close" type="button" aria-label="关闭"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </header>
      <div class="user-settings">
        <div class="user-settings-home">
          <div class="account-summary">
            <button class="profile-summary-avatar avatar-sprite" type="button" data-user-panel="avatar" aria-label="更换头像"></button>
            <div><strong class="profile-tier">本机工作区</strong><small class="account-summary-copy">资料与作品集仅保存在当前设备</small><button class="account-logout" type="button" hidden>退出友间</button><small class="account-summary-note" role="status" hidden></small></div>
          </div>
          <button class="user-settings-entry account-entry" type="button" data-user-panel="account">
            <span><strong>友间登录</strong><small>发布、分享和下载云端副本</small></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>
          </button>
          <button class="user-settings-entry" type="button" data-user-panel="nickname">
            <span><strong>修改昵称</strong><small class="nickname-setting-current"></small></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>
          </button>
          <a class="user-settings-entry" href="/account/applications/"><span><strong>已授权应用</strong><small>查看和撤销相册访问权限</small></span><span aria-hidden="true">→</span></a>
          <a class="user-settings-entry" href="/developer/"><span><strong>开发者平台</strong><small>登记应用与管理 OAuth 权限</small></span><span aria-hidden="true">→</span></a>
          <p class="geocode-quota-summary" role="status" hidden></p>
          <button class="user-settings-entry vip-claim" type="button" hidden><span><strong>领取创始 VIP 铭牌</strong><small>前 100 位注册用户 · 每周 100 次免费解析</small></span><span>→</span></button>
          <p class="vip-claim-note" role="status" hidden></p>
          <button class="user-settings-entry" type="button" data-user-panel="geo">
            <span><strong>地理解析服务</strong><small>高德与 OpenCage 服务 Key</small></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>
          </button>
          <button class="user-settings-entry" type="button" data-user-panel="logo">
            <span><strong>我的 LOGO</strong><small class="logo-settings-description">添加并管理当前设备的 LOGO</small></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>
          </button>
        </div>
        <section class="user-subpanel nickname-setting" data-user-view="nickname" hidden>
          <button class="user-panel-back" type="button" data-user-back><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 3-5 5 5 5"/></svg><span>修改昵称</span></button>
          <form class="nickname-form account-auth-form">
            <label><span>昵称</span><input class="nickname-input" maxlength="24" autocomplete="nickname" placeholder="如何称呼你" required></label>
            <p class="nickname-note account-service-note" role="status" hidden></p>
          </form>
        </section>
        <section class="user-subpanel account-setting" data-user-view="account" hidden>
          <button class="user-panel-back" type="button" data-user-back><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 3-5 5 5 5"/></svg><span>友间登录</span></button>
          <button class="sermo-login" type="button">使用友间登录</button><p class="sermo-entry-note" role="status" hidden></p>
          <p class="account-service-note" role="status">登录后可发布相册或下载云端副本。相册编辑始终保存在本机。</p>
        </section>
        <section class="user-subpanel avatar-setting" data-user-view="avatar" hidden>
          <div class="avatar-panel-heading">
            <button class="user-panel-back" type="button" data-user-back><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 3-5 5 5 5"/></svg><span>更换头像</span></button>
            <button class="current-avatar-upload avatar-sprite" type="button" aria-label="上传自定义头像" title="上传自定义头像"></button>
          </div>
          <input class="custom-avatar-input" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden>
          <div class="avatar-grid" role="radiogroup" aria-label="选择头像"></div>
        </section>
        <section class="user-subpanel geo-setting" data-user-view="geo" hidden>
          <button class="user-panel-back" type="button" data-user-back><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 3-5 5 5 5"/></svg><span>地理解析服务</span></button>
          <div class="service-switch" role="group" aria-label="地名语言">
            <button class="service-option active" data-service="amap" type="button">中文 · 高德</button>
            <button class="service-option" data-service="opencage" type="button">English · OpenCage</button>
          </div>
          <div class="service-key service-key-amap">
            <label class="key-label" for="amap-key">AMAP WEB SERVICE KEY</label>
            <input class="key-input amap-key" id="amap-key" type="password" autocomplete="off" placeholder="高德 Web 服务 Key" />
          </div>
          <div class="service-key service-key-opencage" hidden>
            <label class="key-label" for="opencage-key">OPENCAGE API KEY</label>
            <input class="key-input opencage-key" id="opencage-key" type="password" autocomplete="off" placeholder="OpenCage API Key" />
          </div>
          <p class="privacy">Key 仅保存在当前浏览器，不会随照片导出。</p>
        </section>
        <section class="user-subpanel logo-setting" data-user-view="logo" hidden>
          <div class="logo-panel-heading">
            <button class="user-panel-back" type="button" data-user-back><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 3-5 5 5 5"/></svg><span>我的 LOGO</span></button>
            <button class="custom-logo-upload" type="button" aria-label="上传 LOGO" title="上传 LOGO"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h10v12H4zM6.5 15l2.8-3 2.1 2 2.6-3M8 9.5h.01M18 5v6M15 8h6"/></svg></button>
          </div>
          <input class="custom-logo-input" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" multiple hidden>
          <div class="logo-library" aria-label="我的 LOGO"></div>
        </section>
      </div>
      <footer class="user-dialog-footer"><button class="user-done" type="button">完成</button></footer>
    </section>
  </div>
  <div class="info-modal" aria-hidden="true">
    <div class="info-modal-backdrop"></div>
    <section class="info-dialog" role="dialog" aria-modal="true" aria-labelledby="info-dialog-title">
      <header class="display-dialog-header">
        <div><p class="eyebrow">Frame metadata</p><h2 id="info-dialog-title">编辑信息</h2></div>
        <button class="info-modal-close display-modal-close" type="button" aria-label="关闭"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </header>
      <form class="info-form"></form>
    </section>
  </div>
  <div class="delete-modal" aria-hidden="true">
    <div class="delete-modal-backdrop"></div>
    <section class="delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-dialog-title" aria-describedby="delete-dialog-copy">

      <h2 id="delete-dialog-title">删除这张照片？</h2>
      <p id="delete-dialog-copy">照片及其编辑信息会从本地作品集中移除。</p>
      <div class="delete-dialog-actions"><button class="delete-modal-cancel" type="button">取消</button><button class="delete-modal-confirm" type="button">确认删除</button></div>
    </section>
  </div>
  <div class="sync-confirm-modal" aria-hidden="true">
    <div class="sync-confirm-backdrop"></div>
    <section class="delete-dialog sync-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="sync-confirm-title" aria-describedby="sync-confirm-copy">
      <h2 id="sync-confirm-title">发布作品集？</h2>
      <p id="sync-confirm-copy"></p>
      <div class="delete-dialog-actions"><button class="sync-confirm-cancel" type="button">取消</button><button class="sync-confirm-submit" type="button">发布</button></div>
    </section>
  </div>
  <div class="share-modal" aria-hidden="true">
    <div class="share-modal-backdrop"></div>
    <section class="share-dialog" role="dialog" aria-modal="true" aria-labelledby="share-dialog-title">
      <header><div><h2 id="share-dialog-title">分享作品集</h2></div><button class="share-modal-close" type="button" aria-label="关闭">×</button></header>
      <div class="share-content">
        <canvas class="share-qr" width="220" height="220" aria-label="作品集分享二维码"></canvas>
        <div class="share-copy"><strong class="share-collection-name"></strong><p>扫码或复制链接，即可打开已发布的只读作品集。</p><div class="share-link-row"><input class="share-link" type="text" readonly aria-label="分享链接"><button class="share-copy-button" type="button">复制链接</button></div><p><a class="share-preview" target="_blank" rel="noopener">查看分享页 ↗</a><button class="share-publish-again" type="button">发布本机更新</button></p></div>
      </div>
    </section>
  </div>`;

const el = Object.fromEntries(['photo','empty','place','coordinates','meta','picker','select','customize','collection-share','user-menu','mobile-user-menu','mobile-library-back','mobile-collection-list','mobile-collection-new','carousel-viewport','carousel-track','folio-nav','technical','export-run','export-menu','delete-current','canvas-lock','canvas-info','canvas-info-panel','canvas-info-close','canvas-sync-panel','canvas-sync-close','sync-status-body','amap-key','opencage-key','service-key-amap','service-key-opencage','crop-hint','crop-mode-control','display-modal','display-settings-list','display-modal-close','display-cancel','display-apply','user-modal','user-modal-close','user-settings-home','avatar-grid','current-avatar-upload','custom-avatar-input','custom-logo-upload','custom-logo-input','logo-library','user-done','info-modal','info-modal-close','info-form','delete-modal','delete-modal-cancel','delete-modal-confirm','sync-confirm-modal','sync-confirm-cancel','sync-confirm-submit','share-modal','share-modal-close','share-qr','share-link','share-copy-button','collection-modal','collection-settings-trigger','collection-settings-modal','collection-settings-close','collection-rename-action','collection-delete-action','collection-delete-modal','collection-delete-cancel','collection-delete-confirm','workspace-collection-name','collection-list','collection-form','collection-input','collection-form-cancel','collection-new'].map(c => [c, document.querySelector(`.${c}`)]));
let { collections, activeId: activeCollectionId } = loadCollections(DEFAULT_DISPLAY_SETTINGS);
let displaySettings = cloneDisplaySettings(collections.find(item => item.id === activeCollectionId)?.settings || DEFAULT_DISPLAY_SETTINGS);
saveCollections(collections, activeCollectionId);
let customLogos = [];
let customAvatarUrl = '';
let geoService = displaySettings.locationService;

function activeCollection() {
  return collections.find(item => item.id === activeCollectionId && !item.cloudDeleted)
    || collections.find(item => !item.cloudDeleted);
}

function saveActiveDisplaySettings() {
  const collection = activeCollection();
  if (!collection) return;
  collection.settings = cloneDisplaySettings(displaySettings);
  saveCollections(collections, activeCollectionId);
}

const searchFields = [...document.querySelectorAll('[data-album-search]')];
const workspaceStatus = document.querySelector('.workspace-status');
let noticeTimeout;

function notifyWorkspace(message, { pending = false, error = false } = {}) {
  clearTimeout(noticeTimeout);
  workspaceStatus.textContent = message;
  workspaceStatus.hidden = !message;
  workspaceStatus.classList.toggle('error', error);
  if (message && !pending) noticeTimeout = setTimeout(() => { workspaceStatus.hidden = true; }, error ? 8500 : 5000);
}

function renderAlbumLists() {
  const ordered = collections.filter(item => !item.cloudDeleted).sort((a, b) => b.createdAt - a.createdAt);
  const query = searchFields[0].value.trim().toLocaleLowerCase();
  const visible = ordered.filter(item => `${item.name} ${item.description || ''}`.toLocaleLowerCase().includes(query));
  for (const list of [el['collection-list'], el['mobile-collection-list']]) {
    const focusedId = list.contains(document.activeElement) ? document.activeElement.dataset.collectionId : null;
    list.innerHTML = visible.map(collectionCardMarkup).join('') || '<p class="library-no-results">没有找到匹配的作品集</p>';
    if (focusedId) list.querySelector(`[data-collection-id="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true });
  }
  document.querySelector('.library-count').textContent = `${ordered.length} 本相册`;
}

searchFields.forEach(field => field.addEventListener('input', () => {
  for (const input of searchFields) if (input !== field) input.value = field.value;
  renderAlbumLists();
}));

function renderCollections({ refreshCovers = true } = {}) {
  el['workspace-collection-name'].textContent = activeCollection()?.name || '未命名作品集';
  renderAlbumLists();
  renderSyncStatus();
  if (refreshCovers) refreshCollectionCovers();
}

function collectionCardMarkup(collection) {
  const stats = collectionStats.get(collection.id);
  const cover = collectionCovers.get(collection.id)?.url;
  const date = Number.isFinite(new Date(collection.createdAt).getTime()) ? formatCollectionDate(collection.createdAt) : '';
  const selected = collection.id === activeCollectionId;
  return `<button type="button" ${selected ? 'aria-current="true"' : ''} class="collection-card${selected ? ' active' : ''}" data-collection-id="${escapeHtml(collection.id)}">
    <span class="collection-cover" aria-hidden="true">${cover ? `<img src="${cover}" alt="" loading="lazy" decoding="async">` : '<span class="cover-placeholder"></span>'}</span>
    <span class="collection-card-meta"><strong>${escapeHtml(collection.name)}</strong><small>${stats ? `${stats.count} 张照片` : '本机相册'}${date ? ` · ${date}` : ''}</small></span>
  </button>`;
}

async function refreshCollectionCovers() {
  const revision = ++collectionCoverRevision;
  try {
    const records = await loadPhotos();
    if (revision !== collectionCoverRevision) return;
    const byAlbum = new Map();
    for (const record of records) {
      if (record.cloudDeleted) continue;
      if (!byAlbum.has(record.collectionId)) byAlbum.set(record.collectionId, []);
      byAlbum.get(record.collectionId).push(record);
    }
    const visible = collections.filter(item => !item.cloudDeleted);
    collectionStats = new Map(visible.map(item => [item.id, { count: byAlbum.get(item.id)?.length || 0 }]));
    const desired = new Map();
    for (const collection of visible) {
      const group = byAlbum.get(collection.id) || [];
      const first = group.find(photo => photo.id === collection.coverPhotoId)
        || applyPhotoOrder(group, collection.photoOrder)[0];
      if (first) desired.set(collection.id, first);
    }
    for (const [id, previous] of collectionCovers) {
      if (desired.get(id)?.id === previous.id) continue;
      URL.revokeObjectURL(previous.url);
      collectionCovers.delete(id);
    }
    renderAlbumLists();
    for (const [id, photo] of desired) {
      if (collectionCovers.has(id)) continue;
      try {
        const preview = await createPreview(photo.file);
        const blob = await makeThumbnail(preview, 480).catch(() => preview);
        if (revision !== collectionCoverRevision) return;
        const url = URL.createObjectURL(blob);
        collectionCovers.set(id, { id: photo.id, url });
        for (const cover of document.querySelectorAll(`[data-collection-id="${CSS.escape(id)}"] .collection-cover`)) {
          const image = new Image();
          image.alt = '';
          image.decoding = 'async';
          image.src = url;
          cover.replaceChildren(image);
        }
      } catch (error) {
        console.warn('无法生成相册封面', error);
      }
    }
  } catch (error) {
    console.warn('无法读取相册列表', error);
  }
}

async function makeThumbnail(preview, size) {
  const bitmap = await createImageBitmap(preview);
  try {
    const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', .82)) || preview;
  } finally { bitmap.close(); }
}

function formatCollectionDate(value) {
  const date = new Date(Number(value));
  const now = new Date();
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((dayStart - targetStart) / 86400000);
  if (days === 0) return '今天';
  if (days === 1) return '昨天';
  if (days > 1 && days < 7) return `星期${'日一二三四五六'[date.getDay()]}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}
el['amap-key'].value = localStorage.getItem('amap-key') || '';
el['opencage-key'].value = localStorage.getItem('opencage-key') || '';
el['amap-key'].addEventListener('input', () => {
  const key = el['amap-key'].value.trim();
  if (key) localStorage.setItem('amap-key', key);
  else localStorage.removeItem('amap-key');
});
el['opencage-key'].addEventListener('input', () => {
  const key = el['opencage-key'].value.trim();
  if (key) localStorage.setItem('opencage-key', key);
  else localStorage.removeItem('opencage-key');
});
el['amap-key'].addEventListener('change', updatePlace);
el['opencage-key'].addEventListener('change', updatePlace);

const AVATAR_COUNT = 36;
const storedAvatar = Number.parseInt(localStorage.getItem('user-avatar-index') || '', 10);
let avatarIndex = Number.isInteger(storedAvatar) && storedAvatar >= 0 && storedAvatar < AVATAR_COUNT
  ? storedAvatar
  : Math.floor(Math.random() * AVATAR_COUNT);
localStorage.setItem('user-avatar-index', String(avatarIndex));

function avatarPosition(target, index) {
  target.style.setProperty('--avatar-column', String(index % 6));
  target.style.setProperty('--avatar-row', String(Math.floor(index / 6)));
}

function renderAvatars() {
  const useCustom = localStorage.getItem('custom-avatar-enabled') === 'true' && customAvatarUrl;
  [el['user-menu'], el['mobile-user-menu'], el['current-avatar-upload'], document.querySelector('.profile-summary-avatar')].forEach(target => {
    target.classList.toggle('avatar-sprite', !useCustom);
    target.classList.toggle('custom-avatar', Boolean(useCustom));
    target.style.backgroundImage = useCustom ? `url("${customAvatarUrl}")` : '';
    if (!useCustom) avatarPosition(target, avatarIndex);
  });
  el['avatar-grid'].innerHTML = `${Array.from({ length: AVATAR_COUNT }, (_, index) => `
    <button class="avatar-choice avatar-sprite${!useCustom && index === avatarIndex ? ' active' : ''}" type="button" role="radio" aria-label="头像 ${index + 1}" aria-checked="${!useCustom && index === avatarIndex}" data-avatar="${index}" style="--avatar-column:${index % 6};--avatar-row:${Math.floor(index / 6)}"></button>
  `).join('')}`;
}

function selectedLogoUrl(settings = displaySettings) {
  if (!settings.customLogoEnabled) return logoUrl;
  return customLogos.find(logo => logo.id === settings.customLogoId)?.url || logoUrl;
}

function renderLogoLibrary() {
  el['logo-library'].innerHTML = customLogos.length
    ? customLogos.map((logo, index) => `<div class="logo-library-item">
        <img src="${logo.url}" alt="我的 LOGO ${index + 1}">
        <button type="button" data-remove-logo="${logo.id}" aria-label="删除 LOGO ${index + 1}">×</button>
      </div>`).join('')
    : '<p class="logo-library-empty">尚未添加 LOGO</p>';
}

function showUserPanel(name = '') {
  if (!name || name === 'geo') refreshGeocodeQuota();
  el['user-settings-home'].hidden = Boolean(name);
  document.querySelectorAll('[data-user-view]').forEach(panel => {
    panel.hidden = panel.dataset.userView !== name;
  });
  el['user-done'].textContent = name === 'nickname' ? '保存' : '完成';
  if (name === 'nickname') {
    document.querySelector('.nickname-input').value = localRepositories.profile.load()?.nickname || cloudUser?.nickname || '';
    document.querySelector('.nickname-note').hidden = true;
    requestAnimationFrame(() => document.querySelector('.nickname-input').focus());
  }
  document.querySelector('.nickname-setting-current').textContent = localRepositories.profile.load()?.nickname || cloudUser?.nickname || '';
}

let cloudUser = null;
let geocodeQuota = null;
let quotaRequest = null;
function renderGeocodeQuota() {
  const node = document.querySelector('.geocode-quota-summary');
  node.hidden = !cloudUser;
  document.querySelector('.vip-claim').hidden = !cloudUser || !geocodeQuota?.vip_eligible;
  if (!cloudUser) document.querySelector('.vip-claim-note').hidden = true;
  if (!cloudUser) return;
  node.textContent = geocodeQuota
    ? `云端解析剩余 ${geocodeQuota.remaining} 次 · 注册赠送 ${geocodeQuota.grant_remaining} 次${geocodeQuota.is_vip ? ` · 本周 VIP ${geocodeQuota.weekly_remaining}/${geocodeQuota.weekly_limit} 次${geocodeQuota.vip_number ? ` · 铭牌 #${String(geocodeQuota.vip_number).padStart(3, '0')}` : ''}` : ''}${geocodeQuota.remaining === 0 ? ' · 额度已用完，请填写个人 API Key' : ''}`
    : '正在查询云端解析额度…';
  node.classList.toggle('quota-exhausted', geocodeQuota?.remaining === 0);
  document.querySelector('.vip-claim').hidden = !geocodeQuota?.vip_eligible;
}
async function refreshGeocodeQuota() {
  if (!cloudUser) { geocodeQuota = null; renderGeocodeQuota(); return; }
  if (quotaRequest) return quotaRequest;
  const owner = cloudUser.id;
  renderGeocodeQuota();
  quotaRequest = cloudAccountRepository.request('/geocode/quota').then(quota => {
    if (cloudUser?.id === owner) { geocodeQuota = quota; renderGeocodeQuota(); }
  }).catch(() => {
    if (cloudUser?.id === owner) document.querySelector('.geocode-quota-summary').textContent = '暂时无法查询云端解析额度，重新打开设置可重试';
  }).finally(() => { quotaRequest = null; });
  return quotaRequest;
}
document.querySelector('.vip-claim').addEventListener('click', async event => {
  const button = event.currentTarget;
  const note = document.querySelector('.vip-claim-note');
  const owner = cloudUser?.id;
  button.disabled = true;
  try {
    const quota = await cloudAccountRepository.request('/vip/claim', {method: 'POST'});
    if (cloudUser?.id !== owner) return;
    geocodeQuota = quota;
    renderGeocodeQuota();
    note.textContent = `已领取创始 VIP 铭牌 #${String(quota.vip_number).padStart(3, '0')}，每周一更新额度`;
    note.hidden = false;
  } catch (error) { note.textContent = error.message; note.hidden = false; }
  finally { button.disabled = false; }
});
const syncTasks = new Map();
const pendingImports = new Map();
let syncDetailCollectionId = activeCollectionId;
let syncPanelMode = 'global';
let remoteAlbums = [];
let remoteAlbumsMessage = '';
let remoteAlbumsRequest;

function renderUserIdentity() {
  const localProfile = localRepositories.profile.load();
  document.querySelectorAll('.profile-tier').forEach(node => { node.textContent = cloudUser ? '已登录友间' : '本机工作区'; });
  document.querySelectorAll('.profile-nickname').forEach(node => { node.textContent = localProfile?.nickname || cloudUser?.nickname || '留幅用户'; });
  document.querySelector('.account-summary-copy').textContent = cloudUser
    ? '相册保存在本机，可手动发布云端副本'
    : '本机相册可离线使用，登录友间后可发布';
  document.querySelector('.account-entry').hidden = Boolean(cloudUser);
  document.querySelector('.account-logout').hidden = !cloudUser;
  renderSyncStatus();
}

function setSyncTask(key, next) {
  syncTasks.set(key, next);
  renderSyncStatus();
}

function taskProgress(task) {
  if (task.phase === 'error') return task.error;
  if (task.phase === 'success') return task.message || '已发布';
  return task.total ? `${task.message} · ${task.current}/${task.total}` : task.message;
}

function renderSyncStatus() {
  const running = [...syncTasks.values()].some(task => task.phase === 'running');
  const failed = [...syncTasks.values()].some(task => task.phase === 'error');
  document.querySelectorAll('.global-sync').forEach(button => {
    button.classList.toggle('syncing', running);
    button.classList.toggle('sync-error', failed);
    button.title = '云端副本';
  });
  const collection = activeCollection();
  const task = syncTasks.get(collection?.id);
  const share = el['collection-share'];
  share.classList.toggle('syncing', task?.phase === 'running');
  share.classList.toggle('sync-error', task?.phase === 'error');
  share.classList.toggle('published', Boolean(collection?.sharePath));
  share.title = collection?.sharePath ? '查看公开链接或发布更新' : '发布并分享作品集';

  const detail = collections.find(item => item.id === syncDetailCollectionId);
  const detailTask = syncTasks.get(detail?.id);
  if (syncPanelMode === 'collection' && detail) {
    el['sync-status-body'].innerHTML = `<section class="sync-row">
      <div><strong>${escapeHtml(detail.name)}</strong><small role="status">${escapeHtml(detailTask ? taskProgress(detailTask) : '相册编辑保存在本机')}</small></div>
      <button type="button" data-sync-collection="${escapeHtml(detail.id)}" ${detailTask?.phase === 'running' ? 'disabled' : ''}>${cloudUser ? '发布' : '友间登录'}</button>
    </section>`;
    return;
  }
  const list = remoteAlbums.map(album => {
    const status = syncTasks.get(album.id);
    const busy = status?.phase === 'running' ? 'disabled' : '';
    return `<section class="sync-row">
      <div><strong>${escapeHtml(album.name)}</strong><small role="status">${escapeHtml(status ? taskProgress(status) : album.share_path ? '已有公开链接' : '云端副本')}</small></div>
      <div class="sync-row-actions">
        <button type="button" data-import-album="${escapeHtml(album.id)}" ${busy}>下载到本机</button>
        ${album.share_path ? `<button type="button" data-revoke-album="${escapeHtml(album.id)}" ${busy}>撤销链接</button>` : ''}
      </div>
    </section>`;
  }).join('');
  el['sync-status-body'].innerHTML = cloudUser
    ? `<section class="sync-row"><div><strong>云端副本</strong><small role="status">${escapeHtml(remoteAlbumsMessage || '下载时另存为一个本机相册')}</small></div><button type="button" data-refresh-albums>刷新</button></section>${list}`
    : '<section class="sync-row"><div><strong>云端副本</strong><small>登录后可发布、分享或下载。</small></div><button type="button" data-cloud-signin>友间登录</button></section>';
}

let cloudSignInIntent = null;
const cloudIntentKey = 'stillfolio-cloud-return-v1';

function openCloudSignIn(intent = null) {
  cloudSignInIntent = intent;
  closeSyncPanel();
  openUserModal();
  showUserPanel('account');
}

async function refreshRemoteAlbums() {
  if (!cloudUser || remoteAlbumsRequest) return remoteAlbumsRequest;
  if (!navigator.onLine) {
    remoteAlbumsMessage = '当前离线，请联网后刷新';
    renderSyncStatus();
    return;
  }
  const owner = cloudUser.id;
  remoteAlbumsMessage = '正在读取云端副本…';
  renderSyncStatus();
  remoteAlbumsRequest = (async () => {
    try {
      const albums = await cloudSyncRepository.listCollections();
      if (cloudUser?.id !== owner) return;
      remoteAlbums = albums;
      remoteAlbumsMessage = albums.length ? '' : '暂无云端副本';
    } catch (error) {
      if (cloudUser?.id === owner) remoteAlbumsMessage = error.message;
    } finally {
      remoteAlbumsRequest = null;
      renderSyncStatus();
    }
  })();
  return remoteAlbumsRequest;
}

function ensureCloudOwner(owner) {
  if (cloudUser?.id !== owner || cloudAccountRepository.user?.id !== owner) throw new Error('请重新登录友间后重试');
}

async function downloadRemoteAlbum(album) {
  const owner = cloudUser?.id;
  if (!owner || syncTasks.get(album.id)?.phase === 'running') return;
  try {
    setSyncTask(album.id, { phase: 'running', message: '正在下载' });
    const collection = await restoreAlbumCopy(album, (current, total) => {
      setSyncTask(album.id, { phase: 'running', message: '正在下载', current, total });
    }, () => ensureCloudOwner(owner), downloaded => {
      const next = [...collections, downloaded];
      saveCollections(next, activeCollectionId);
      collections = next;
    });
    setSyncTask(album.id, { phase: 'success', message: '已另存到本机' });
    const logoId = collection.settings.customLogoId;
    if (collection.settings.customLogoEnabled && logoId && !customLogos.some(logo => logo.id === logoId)) {
      const blob = await loadAsset(logoId);
      if (blob) customLogos.push({ id: logoId, blob, url: URL.createObjectURL(blob) });
    }
    renderCollections();
    await switchCollection(collection.id);
    closeSyncPanel();
    if (mobileViewport.matches) openMobileEditor();
    notifyWorkspace('已将云端副本另存到本机');
  } catch (error) {
    setSyncTask(album.id, { phase: 'error', error: error.message });
    if (!cloudAccountRepository.user) restoreAccount();
  }
}

async function revokeRemoteAlbum(album) {
  const owner = cloudUser?.id;
  if (!owner || !window.confirm(`撤销“${album.name}”的公开链接？云端副本仍可下载。`)) return;
  try {
    setSyncTask(album.id, { phase: 'running', message: '正在撤销链接' });
    ensureCloudOwner(owner);
    await cloudSyncRepository.revokeShare(album.id);
    ensureCloudOwner(owner);
    album.share_path = '';
    for (const collection of collections) {
      if (collection.cloudId === album.id) collection.sharePath = '';
    }
    saveCollections(collections, activeCollectionId);
    setSyncTask(album.id, { phase: 'success', message: '链接已撤销' });
    if (photos.length) updateDisplaySlots(photos[current]);
  } catch (error) {
    setSyncTask(album.id, { phase: 'error', error: error.message });
    if (!cloudAccountRepository.user) restoreAccount();
  }
}

async function syncCollectionToCloud(collectionId) {
  const owner = cloudUser?.id;
  const collection = collections.find(item => item.id === collectionId);
  if (!owner || !collection || syncTasks.get(collection.id)?.phase === 'running') return;
  setSyncTask(collectionId, { phase: 'running', message: '正在准备发布' });
  openSyncPanel(collectionId, 'collection');
  try {
    if (!navigator.onLine) throw new Error('当前离线。联网后可重新发布，本机相册已保留。');
    await pendingImports.get(collection.id);
    const records = (await loadPhotos(collection.id)).filter(photo => !photo.cloudDeleted);
    const snapshot = structuredClone(collection);
    const logo = snapshot.settings.customLogoEnabled && customLogos.find(item => item.id === snapshot.settings.customLogoId);
    const share = await publishAlbum(snapshot, records, loadInfoCandidatesFor(collectionId), logo, (current, total) => {
      setSyncTask(collectionId, { phase: 'running', message: '正在发布', current, total });
    }, () => ensureCloudOwner(owner));
    ensureCloudOwner(owner);
    collection.cloudId = share.id;
    collection.cloudOwnerId = owner;
    collection.sharePath = share.path;
    saveCollections(collections, activeCollectionId);
    setSyncTask(collectionId, { phase: 'success' });
    if (activeCollectionId === collectionId) {
      if (photos.length) updateDisplaySlots(photos[current]);
      closeSyncPanel();
      await showShareLink(collection);
    }
  } catch (error) {
    setSyncTask(collectionId, { phase: 'error', error: error.message });
    if (!cloudAccountRepository.user) restoreAccount();
  }
}

function closeSyncPanel() {
  el['canvas-sync-panel'].classList.remove('open');
  el['canvas-sync-panel'].classList.remove('collection-sync-panel');
  el['canvas-sync-panel'].setAttribute('aria-hidden', 'true');
  el['collection-share'].setAttribute('aria-expanded', 'false');
  document.querySelectorAll('.global-sync').forEach(button => button.setAttribute('aria-expanded', 'false'));
}

function openSyncPanel(collectionId = activeCollectionId, mode = 'global') {
  syncDetailCollectionId = collectionId;
  syncPanelMode = mode;
  closeCanvasInfo();
  renderSyncStatus();
  el['canvas-sync-panel'].classList.toggle('collection-sync-panel', mode === 'collection');
  el['canvas-sync-panel'].classList.add('open');
  el['canvas-sync-panel'].setAttribute('aria-hidden', 'false');
  el['collection-share'].setAttribute('aria-expanded', String(mode === 'collection'));
  document.querySelectorAll('.global-sync').forEach(target => target.setAttribute('aria-expanded', String(mode === 'global')));
  renderSyncStatus();
  if (mode === 'global') refreshRemoteAlbums();
}

document.querySelectorAll('.global-sync').forEach(button => button.addEventListener('click', () => {
  if (el['canvas-sync-panel'].classList.contains('open')) closeSyncPanel();
  else openSyncPanel(activeCollectionId, 'global');
}));
el['canvas-sync-close'].addEventListener('click', closeSyncPanel);
el['sync-status-body'].addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.hasAttribute('data-cloud-signin')) openCloudSignIn({ mode: 'library' });
  if (button.hasAttribute('data-refresh-albums')) refreshRemoteAlbums();
  if (button.dataset.syncCollection) requestCollectionSync(button.dataset.syncCollection);
  const album = remoteAlbums.find(item => item.id === (button.dataset.importAlbum || button.dataset.revokeAlbum));
  if (album && button.dataset.importAlbum) downloadRemoteAlbum(album);
  if (album && button.dataset.revokeAlbum) revokeRemoteAlbum(album);
});

async function deleteCollection(collectionId) {
  const collection = collections.find(item => item.id === collectionId);
  if (!collection || syncTasks.get(collectionId)?.phase === 'running') return false;
  await pendingImports.get(collection.id);
  const records = await loadPhotos(collection.id);
  await removePhotos(records.map(item => item.id));
  localStorage.removeItem(`metadata-candidates-v2:${collection.id}`);
  collections = collections.filter(item => item.id !== collection.id);
  if (!collections.some(item => !item.cloudDeleted)) collections.push(createCollection('我的第一本相册', DEFAULT_DISPLAY_SETTINGS));
  if (activeCollectionId === collection.id) activeCollectionId = collections.find(item => !item.cloudDeleted).id;
  saveCollections(collections, activeCollectionId);
  displaySettings = cloneDisplaySettings(activeCollection().settings);
  geoService = displaySettings.locationService;
  renderCollections();
  closeSyncPanel();
  await restoreArchive();
  return true;
}

function closeSyncConfirmation() {
  el['sync-confirm-modal'].classList.remove('open');
  el['sync-confirm-modal'].setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
}

async function requestCollectionSync(collectionId) {
  const collection = collections.find(item => item.id === collectionId);
  if (!collection) return;
  if (!navigator.onLine) return notifyWorkspace('当前离线，联网后即可发布作品集。', { error: true });
  if (accountRestorePromise) await accountRestorePromise;
  if (!cloudUser || (!cloudAccountRepository.user && !await restoreAccount())) {
    return openCloudSignIn({ mode: 'publish', collectionId });
  }
  if (syncTasks.get(collectionId)?.phase === 'running') return openSyncPanel(collectionId, 'collection');
  closeSyncPanel();
  el['sync-confirm-modal'].dataset.collectionId = collection.id;
  const updating = Boolean(collection.sharePath);
  document.querySelector('#sync-confirm-copy').textContent = updating
    ? '当前本机内容将替换线上作品集。已有链接继续有效。'
    : '将当前作品集上传到云端。拿到链接的人可以查看已发布的照片。';
  el['sync-confirm-submit'].textContent = updating ? '发布更新' : '发布并生成链接';
  document.querySelector('#sync-confirm-title').textContent = `发布“${collection.name}”？`;
  el['sync-confirm-modal'].classList.add('open');
  el['sync-confirm-modal'].setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => el['sync-confirm-cancel'].focus());
}

el['sync-confirm-cancel'].addEventListener('click', closeSyncConfirmation);
document.querySelector('.sync-confirm-backdrop').addEventListener('click', closeSyncConfirmation);
el['sync-confirm-submit'].addEventListener('click', () => {
  const collectionId = el['sync-confirm-modal'].dataset.collectionId || activeCollectionId;
  closeSyncConfirmation();
  syncCollectionToCloud(collectionId);
});

function closeShareModal() {
  el['share-modal'].classList.remove('open');
  el['share-modal'].setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
}

async function showShareLink(collection) {
  const url = new URL(collection.sharePath, window.location.origin).href;
  document.querySelector('.share-collection-name').textContent = collection.name;
  el['share-link'].value = url;
  document.querySelector('.share-preview').href = url;
  await QRCode.toCanvas(el['share-qr'], url, { width: 220, margin: 1, color: { dark: '#201f1b', light: '#f5f3ed' } });
  el['share-modal'].dataset.collectionId = collection.id;
  el['share-modal'].classList.add('open');
  el['share-modal'].setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
}

el['collection-share'].addEventListener('click', () => {
  const collection = activeCollection();
  if (!collection) return;
  const task = syncTasks.get(collection.id);
  if (task?.phase === 'running' || task?.phase === 'error') return openSyncPanel(collection.id, 'collection');
  if (collection.sharePath) showShareLink(collection).catch(error => {
    setSyncTask(collection.id, { phase: 'error', error: error.message });
    openSyncPanel(collection.id, 'collection');
  });
  else requestCollectionSync(collection.id);
});
document.querySelector('.share-publish-again').addEventListener('click', () => {
  const collectionId = el['share-modal'].dataset.collectionId;
  closeShareModal();
  requestCollectionSync(collectionId);
});
el['share-modal-close'].addEventListener('click', closeShareModal);
document.querySelector('.share-modal-backdrop').addEventListener('click', closeShareModal);
el['share-copy-button'].addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(el['share-link'].value);
  } catch {
    el['share-link'].focus();
    el['share-link'].select();
    notifyWorkspace('链接已选中，请手动复制。', { error: true });
    return;
  }
  el['share-copy-button'].textContent = '已复制';
  setTimeout(() => { el['share-copy-button'].textContent = '复制链接'; }, 1400);
});

function openUserModal() {
  renderAvatars();
  renderLogoLibrary();
  renderUserIdentity();
  showUserPanel();
  el['user-modal'].classList.add('open');
  el['user-modal'].setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
}

function closeUserModal() {
  cloudSignInIntent = null;
  el['user-modal'].classList.remove('open');
  el['user-modal'].setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
}

renderAvatars();
renderUserIdentity();

function applyLocalProfile(profile) {
  if (!profile) return;
  document.querySelectorAll('.profile-nickname').forEach(node => { node.textContent = profile.nickname; });
  if (profile.avatarType === 'sprite' && Number.isInteger(Number(profile.avatarValue))) {
    avatarIndex = Number(profile.avatarValue);
    localStorage.setItem('user-avatar-index', String(avatarIndex));
    localStorage.setItem('custom-avatar-enabled', 'false');
    renderAvatars();
  }
}

applyLocalProfile(localRepositories.profile.load());

let accountRestorePromise;
function restoreAccount() {
  if (!navigator.onLine || (cloudUser && cloudAccountRepository.user?.id === cloudUser.id)) return Promise.resolve(cloudUser);
  if (accountRestorePromise) return accountRestorePromise;
  accountRestorePromise = cloudAccountRepository.restore().then(user => {
    if (user?.id !== cloudUser?.id) { remoteAlbums = []; remoteAlbumsMessage = ''; }
    cloudUser = user;
    if (user && !localRepositories.profile.load()) {
      localRepositories.profile.save({nickname: user.nickname || '留幅用户', avatarType: 'sprite', avatarValue: avatarIndex});
    }
    renderUserIdentity();
    return user;
  }).finally(() => { accountRestorePromise = null; });
  return accountRestorePromise;
}

document.querySelectorAll('.user-profile-trigger').forEach(trigger => trigger.addEventListener('click', openUserModal));
el['user-modal-close'].addEventListener('click', closeUserModal);
el['user-done'].addEventListener('click', () => {
  if (!document.querySelector('.nickname-setting').hidden) {
    document.querySelector('.nickname-form').requestSubmit();
    return;
  }
  closeUserModal();
});
document.querySelector('.user-modal-backdrop').addEventListener('click', closeUserModal);
document.querySelector('.nickname-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = document.querySelector('.nickname-input');
  const nickname = input.value.trim();
  const note = document.querySelector('.nickname-note');
  if (!nickname) { note.textContent = '请输入昵称'; note.hidden = false; input.focus(); return; }
  const profile = localRepositories.profile.save({...localRepositories.profile.load(), nickname});
  applyLocalProfile(profile);
  renderUserIdentity();
  showUserPanel();
});
document.querySelector('.user-settings').addEventListener('click', event => {
  const entry = event.target.closest('[data-user-panel]');
  const back = event.target.closest('[data-user-back]');
  if (entry) showUserPanel(entry.dataset.userPanel);
  else if (back) showUserPanel();
});

function showAccountMessage(message, isError = false) {
  const note = document.querySelector('.account-summary-note');
  note.textContent = message;
  note.hidden = false;
  note.classList.toggle('error', isError);
}

document.querySelector('.account-logout').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await cloudAccountRepository.logout();
    cloudUser = null;
    document.querySelector('.account-summary-note').hidden = true;
    remoteAlbums = [];
    remoteAlbumsMessage = '';
    renderUserIdentity();
  } catch (error) {
    showAccountMessage(error.message, true);
  } finally {
    button.disabled = false;
  }
});
el['avatar-grid'].addEventListener('click', event => {
  const choice = event.target.closest('[data-avatar]');
  if (!choice) return;
  avatarIndex = Number(choice.dataset.avatar);
  localStorage.setItem('user-avatar-index', String(avatarIndex));
  localStorage.setItem('custom-avatar-enabled', 'false');
  const profile = localRepositories.profile.load();
  localRepositories.profile.save({ nickname: '留幅用户', ...profile, avatarType: 'sprite', avatarValue: avatarIndex });
  renderAvatars();
});
el['current-avatar-upload'].addEventListener('click', () => el['custom-avatar-input'].click());
el['custom-avatar-input'].addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  await saveAsset('custom-avatar', file);
  if (customAvatarUrl) URL.revokeObjectURL(customAvatarUrl);
  customAvatarUrl = URL.createObjectURL(file);
  localStorage.setItem('custom-avatar-enabled', 'true');
  const profile = localRepositories.profile.load();
  localRepositories.profile.save({ nickname: '留幅用户', ...profile, avatarType: 'custom', avatarValue: 'custom-avatar' });
  renderAvatars();
  event.target.value = '';
});
el['custom-logo-upload'].addEventListener('click', () => el['custom-logo-input'].click());
el['custom-logo-input'].addEventListener('change', async event => {
  const files = [...(event.target.files || [])];
  for (const file of files) {
    const id = `custom-logo:${crypto.randomUUID()}`;
    await saveAsset(id, file);
    customLogos.push({ id, blob: file, url: URL.createObjectURL(file) });
  }
  renderLogoLibrary();
  event.target.value = '';
});
el['logo-library'].addEventListener('click', async event => {
  const remove = event.target.closest('[data-remove-logo]');
  if (!remove) return;
  const id = remove.dataset.removeLogo;
  const logo = customLogos.find(item => item.id === id);
  if (logo) URL.revokeObjectURL(logo.url);
  customLogos = customLogos.filter(item => item.id !== id);
  await removeAsset(id);
  if (displaySettings.customLogoId === id) {
    displaySettings.customLogoId = '';
    displaySettings.customLogoEnabled = false;
    saveActiveDisplaySettings();
    if (photos.length) updateDisplaySlots(photos[current]);
  }
  renderLogoLibrary();
});

let canvasLocked = localStorage.getItem('canvas-locked') === 'true';
let editingInfoType = '';
let editingPhotoId = '';
let pendingLocationSource = '';
const INFO_LABELS = { camera: '相机', exposure: '曝光参数', takenAt: '拍摄时间', location: '位置' };
const INFO_FIELDS = {
  camera: [['make', '品牌', 'text'], ['model', '型号', 'text'], ['lens', '镜头', 'text']],
  exposure: [['focalLength', '焦距（mm）', 'number'], ['fNumber', '光圈', 'number'], ['exposure', '快门（秒）', 'number'], ['iso', 'ISO', 'number']],
  takenAt: [['takenDate', '日期', 'date'], ['takenTime', '时刻', 'time']],
  location: [['place', '位置文本', 'text'], ['latitude', '纬度', 'number'], ['longitude', '经度', 'number']],
};
const INFO_FIELD_ROWS = {
  camera: [{ keys: ['make', 'model'], fixed: true }, { keys: ['lens'] }],
  exposure: [{ keys: ['focalLength', 'fNumber'] }, { keys: ['exposure', 'iso'] }],
  takenAt: [{ keys: ['takenDate', 'takenTime'], fixed: true }],
  location: [{ keys: ['place'] }, { keys: ['latitude', 'longitude'], fixed: true }],
};

function loadInfoCandidatesFor(collectionId) {
  try {
    return { camera: [], location: [], ...JSON.parse(localStorage.getItem(`metadata-candidates-v2:${collectionId}`) || '{}') };
  } catch {
    return { camera: [], location: [] };
  }
}

function loadInfoCandidates() {
  return loadInfoCandidatesFor(activeCollectionId);
}

function saveInfoCandidates(candidates) {
  localStorage.setItem(`metadata-candidates-v2:${activeCollectionId}`, JSON.stringify(candidates));

}

function setCanvasLocked(locked) {
  canvasLocked = locked;
  localStorage.setItem('canvas-locked', String(locked));
  document.querySelector('.artboard-wrap').classList.toggle('canvas-locked', locked);
  el['canvas-lock'].classList.toggle('locked', locked);
  el['canvas-lock'].setAttribute('aria-pressed', String(locked));
  el.meta.querySelectorAll('[data-edit-photo]').forEach(button => { button.disabled = locked; });
  el['canvas-lock'].setAttribute('aria-label', locked ? '解锁画布' : '锁定画布');
  el['canvas-lock'].title = locked ? '解锁画布' : '锁定画布';
  el['crop-hint'].hidden = locked || !photos[current]?.cropEnabled;
  document.querySelectorAll('.carousel-slide').forEach(slide => {
    const index = slide.classList.contains('active-slide') ? current : Number(slide.dataset.index);
    const item = photos[index];
    if (item) updateDisplaySlots(item, index, slide);
  });
  if (photos[current]) updateCropMode(photos[current]);
}

function fixedCoordinate(value) {
  if (value === '' || value == null || !Number.isFinite(Number(value))) return '';
  return Number(value).toFixed(6);
}

function infoValues(type, item) {
  if (type === 'location') {
    return {
      place: item.places?.[geoService] || item.place || '',
      latitude: fixedCoordinate(item.exif.latitude),
      longitude: fixedCoordinate(item.exif.longitude),
    };
  }
  if (type === 'takenAt') {
    const value = String(item.exif.takenAt || '');
    const match = value.match(/^(\d{4})[:-](\d{2})[:-](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    return {
      takenDate: match ? `${match[1]}-${match[2]}-${match[3]}` : '',
      takenTime: match?.[4] ? `${match[4]}:${match[5]}:${match[6] || '00'}` : '',
    };
  }
  return Object.fromEntries(INFO_FIELDS[type].map(([key]) => {
    const value = item.exif[key];
    if (value == null || value === '') return [key, ''];
    if (type === 'exposure' && key === 'exposure') return [key, Number(value).toFixed(4)];
    if (type === 'exposure' && key === 'focalLength') return [key, String(Math.round(Number(value)))];
    return [key, value];
  }));
}

function candidateMarkup(type) {
  if (!['camera', 'location'].includes(type)) return '';
  const candidates = loadInfoCandidates()[type] || [];
  return `<section class="candidate-section">
    <div class="candidate-heading"><span>候选库</span><button type="button" data-add-candidate>将当前值加入</button></div>
    <div class="candidate-list">${candidates.length ? candidates.map((candidate, index) => `
      <div class="candidate-row">
        <button type="button" class="candidate-item" data-candidate="${index}">
          <strong>${escapeHtml(type === 'camera' ? [candidate.make, candidate.model].filter(Boolean).join(' · ') || '未命名相机' : candidate.place || '未命名位置')}</strong>
          <small>${escapeHtml(type === 'camera' ? candidate.lens || '无镜头信息' : `${fixedCoordinate(candidate.latitude) || '—'}, ${fixedCoordinate(candidate.longitude) || '—'}`)}</small>
        </button>
        <button type="button" class="candidate-delete" data-delete-candidate="${index}" aria-label="删除候选项">×</button>
      </div>`).join('') : '<p class="candidate-empty">尚无候选项</p>'}</div>
  </section>`;
}

function renderInfoForm(type, draftValues = null) {
  const item = photos[current];
  if (!item) return;
  const values = draftValues || infoValues(type, item);
  const fields = Object.fromEntries(INFO_FIELDS[type].map(field => [field[0], field]));
  const fieldMarkup = ([key, label, inputType]) => key === 'place' ? `
    <label class="info-field field-place"><span>${label}</span><span class="place-resolve-row"><input name="place" type="text" value="${escapeHtml(String(values.place || ''))}"><button type="button" data-resolve-place>解析</button></span></label>` : `
    <label class="info-field field-${key}"><span>${label}</span><input name="${key}" type="${inputType}"${inputType === 'number' ? ` step="${key === 'focalLength' ? '1' : key === 'exposure' ? '0.0001' : 'any'}"` : inputType === 'time' ? ' step="1"' : ''} value="${escapeHtml(String(values[key] ?? ''))}"></label>`;
  document.querySelector('#info-dialog-title').textContent = `编辑${INFO_LABELS[type]}`;
  el['info-form'].innerHTML = `
    <div class="info-fields">${INFO_FIELD_ROWS[type].map(row => `
      <div class="info-field-row${row.keys.length === 2 ? ` two-column${row.fixed ? ' fixed-columns' : ''}` : ''}">${row.keys.map(key => fieldMarkup(fields[key])).join('')}</div>`).join('')}
    </div>
    ${type === 'location' ? '<p class="place-resolve-note" role="alert" hidden></p>' : ''}
    ${type === 'location' ? `<section class="info-location-reference">
      <span class="location-label">位置参考照片</span>
      <button class="location-drop" data-location-drop type="button">
        <span class="location-drop-mark">＋</span>
        <span class="location-drop-copy"><strong>拖入这张照片的位置参考图</strong><small>仅提取 GPS，不会加入作品列表</small></span>
      </button>
      <input data-ref-picker type="file" accept="image/jpeg,image/jpg,image/heic,image/heif,.heic,.heif" hidden>
      <p class="location-status" data-location-status aria-live="polite"></p>
    </section>` : ''}
    ${candidateMarkup(type)}
    <footer class="info-form-footer"><button type="button" data-info-cancel>取消</button><button type="submit">保存修改</button></footer>`;
  if (type === 'location') updateResolveButton();
}

function updateResolveButton() {
  const form = el['info-form'];
  const button = form.querySelector('[data-resolve-place]');
  if (!button) return;
  const lat = form.elements.namedItem('latitude').value;
  const lng = form.elements.namedItem('longitude').value;
  button.disabled = button.dataset.busy === 'true' || lat.trim() === '' || lng.trim() === '' || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng)) || Math.abs(Number(lat)) > 90 || Math.abs(Number(lng)) > 180;
}
el['info-form'].addEventListener('input', updateResolveButton);
el['info-form'].addEventListener('click', async event => {
  const button = event.target.closest('[data-resolve-place]');
  if (!button || button.disabled) return;
  const form = el['info-form'];
  const lat = form.elements.namedItem('latitude').value;
  const lng = form.elements.namedItem('longitude').value;
  const note = form.querySelector('.place-resolve-note');
  button.dataset.busy = 'true'; button.disabled = true; button.textContent = '解析中…';
  note.hidden = true;
  try {
    const place = await resolveCoordinates(geoService, lat, lng);
    if (!button.isConnected || form.elements.namedItem('latitude').value !== lat || form.elements.namedItem('longitude').value !== lng) return;
    form.elements.namedItem('place').value = place;
    note.textContent = '已填入位置文本，保存修改后生效'; note.classList.remove('error'); note.hidden = false;
  } catch (error) {
    if (button.isConnected) { note.textContent = error.message; note.classList.add('error'); note.hidden = false; }
    refreshGeocodeQuota();
  } finally { button.dataset.busy = 'false'; button.textContent = '解析'; updateResolveButton(); }
});

function openInfoModal(type) {
  if (canvasLocked || !INFO_FIELDS[type] || !photos[current]) return;
  editingInfoType = type;
  editingPhotoId = photos[current].id;
  pendingLocationSource = '';
  renderInfoForm(type);
  el['info-modal'].classList.add('open');
  el['info-modal'].setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
}

function closeInfoModal() {
  el['info-modal'].classList.remove('open');
  el['info-modal'].setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
  editingInfoType = '';
  editingPhotoId = '';
  pendingLocationSource = '';
}

function readInfoForm(type) {
  const data = new FormData(el['info-form']);
  return Object.fromEntries(INFO_FIELDS[type].map(([key, , inputType]) => {
    const raw = String(data.get(key) || '').trim();
    return [key, inputType === 'number' ? (raw === '' ? '' : Number(raw)) : raw];
  }));
}

function infoFormChanged(type, item, values) {
  if (!item || pendingLocationSource) return true;
  const previous = infoValues(type, item);
  return INFO_FIELDS[type].some(([key, , inputType]) => {
    if (inputType === 'number') {
      const before = previous[key];
      const after = values[key];
      if (before === '' || before == null) return !(after === '' || after == null);
      if (after === '' || after == null) return true;
      return Number(before) !== Number(after);
    }
    return String(previous[key] ?? '') !== String(values[key] ?? '');
  });
}

async function applyInfoValues(type, values) {
  const original = photos.find(photo => photo.id === editingPhotoId);
  if (!original) throw new Error('此照片已移除，请关闭后重新选择。');
  const item = structuredClone(original);
  if (type === 'location') {
    item.places ||= {};
    item.placeEditedByService ||= {};
    item.exif.latitude = values.latitude === '' ? undefined : values.latitude;
    item.exif.longitude = values.longitude === '' ? undefined : values.longitude;
    item.place = values.place;
    if (pendingLocationSource) {
      item.locationSource = pendingLocationSource;
      item.places = values.place ? { [geoService]: values.place } : {};
      item.placeEditedByService = values.place ? { [geoService]: true } : {};
      item.placeEdited = Boolean(values.place);
    } else {
      item.places[geoService] = values.place;
      item.placeEditedByService[geoService] = true;
      item.placeEdited = true;
    }
  } else if (type === 'takenAt') {
    item.exif.takenAt = values.takenDate
      ? `${values.takenDate.replaceAll('-', ':')} ${values.takenTime || '00:00:00'}`
      : values.takenTime || '';
  } else {
    if (type === 'exposure' && values.focalLength !== '') values.focalLength = Math.round(values.focalLength);
    Object.assign(item.exif, values);
  }
  await savePhoto(item);
  const saved = photos.find(photo => photo.id === item.id);
  if (saved) Object.assign(saved, { ...item, url: saved.url, thumbnailUrl: saved.thumbnailUrl });
  if (saved && photos[current] === saved) show(current);
}

setCanvasLocked(canvasLocked);
el['canvas-lock'].addEventListener('click', () => setCanvasLocked(!canvasLocked));
el['info-modal-close'].addEventListener('click', closeInfoModal);
document.querySelector('.info-modal-backdrop').addEventListener('click', closeInfoModal);
el['info-form'].addEventListener('click', async event => {
  if (event.target.closest('[data-info-cancel]')) closeInfoModal();
  if (event.target.closest('[data-location-drop]')) el['info-form'].querySelector('[data-ref-picker]')?.click();
  const removeCandidate = event.target.closest('[data-delete-candidate]');
  if (removeCandidate) {
    const draft = readInfoForm(editingInfoType);
    const candidates = loadInfoCandidates();
    candidates[editingInfoType] = (candidates[editingInfoType] || []).filter((_, index) => index !== Number(removeCandidate.dataset.deleteCandidate));
    saveInfoCandidates(candidates);
    renderInfoForm(editingInfoType, draft);
    return;
  }
  const add = event.target.closest('[data-add-candidate]');
  if (add) {
    const candidates = loadInfoCandidates();
    const value = readInfoForm(editingInfoType);
    const serialized = JSON.stringify(value);
    if (!(candidates[editingInfoType] || []).some(candidate => JSON.stringify(candidate) === serialized)) {
      candidates[editingInfoType] = [...(candidates[editingInfoType] || []), value];
      saveInfoCandidates(candidates);
    }
    renderInfoForm(editingInfoType, value);
  }
  const candidateButton = event.target.closest('[data-candidate]');
  if (candidateButton) {
    const value = loadInfoCandidates()[editingInfoType][Number(candidateButton.dataset.candidate)];
    for (const [key] of INFO_FIELDS[editingInfoType]) {
      const input = el['info-form'].elements.namedItem(key);
      if (input) input.value = editingInfoType === 'location' && ['latitude', 'longitude'].includes(key)
        ? fixedCoordinate(value[key])
        : value[key] ?? '';
    }
  }
});
el['info-form'].addEventListener('change', event => {
  if (event.target.matches('[data-ref-picker]')) applyReferenceLocation(event.target.files?.[0]);
});
for (const eventName of ['dragenter', 'dragover']) {
  el['info-form'].addEventListener(eventName, event => {
    const drop = event.target.closest('[data-location-drop]');
    if (!drop) return;
    event.preventDefault();
    event.stopPropagation();
    drop.classList.add('dragging');
  });
}
el['info-form'].addEventListener('dragleave', event => {
  const drop = event.target.closest('[data-location-drop]');
  if (!drop) return;
  event.preventDefault();
  event.stopPropagation();
  drop.classList.remove('dragging');
});
el['info-form'].addEventListener('drop', event => {
  const drop = event.target.closest('[data-location-drop]');
  if (!drop) return;
  event.preventDefault();
  event.stopPropagation();
  drop.classList.remove('dragging');
  applyReferenceLocation([...event.dataTransfer.files].find(file => file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name)));
});
el['info-form'].addEventListener('submit', async event => {
  event.preventDefault();
  const item = photos.find(photo => photo.id === editingPhotoId);
  const type = editingInfoType;
  const values = readInfoForm(type);
  const submit = el['info-form'].querySelector('[type="submit"]');
  if (submit?.disabled) return;
  if (submit) submit.disabled = true;
  try {
    if (infoFormChanged(type, item, values)) await applyInfoValues(type, values);
    if (editingInfoType === type && item?.id === editingPhotoId) closeInfoModal();
    notifyWorkspace('已保存照片信息');
  } catch (error) {
    console.error(error);
    notifyWorkspace(item ? '照片信息未保存，请检查存储空间后重试。' : '此照片已移除，请关闭后重新选择。', { error: true });
  } finally {
    if (submit?.isConnected) submit.disabled = false;
  }
});

const fmt = {
  exposure: v => v >= 1 ? `${Number(v).toFixed(1).replace('.0', '')} s` : `1/${Math.round(1 / Number(v))} s`,
  aperture: v => `ƒ/${Number(v).toFixed(1).replace('.0','')}`,
  coord: (v, pos, neg) => `${Math.abs(v).toFixed(6)}° ${v >= 0 ? pos : neg}`,
};

const PHOTO_INFO_DICTIONARY = {
  file: {
    label: '文件',
    fields: {
      name: ['文件名', item => item.file.name],
      dimensions: ['尺寸', item => `${item.width} × ${item.height} PX`],
      size: ['大小', item => item.file.size < 1024 * 1024 ? `${Math.max(1, Math.round(item.file.size / 1024))} KB` : `${(item.file.size / 1024 / 1024).toFixed(1)} MB`],
    },
  },
  camera: {
    label: '相机',
    fields: {
      body: ['设备', item => [item.exif.make, item.exif.model].filter(Boolean).join(' · ') || '—'],
      lens: ['镜头', item => item.exif.lens || '—'],
    },
  },
  exposure: {
    label: '曝光',
    fields: {
      focalLength: ['焦距', item => item.exif.focalLength ? `${Math.round(Number(item.exif.focalLength))} MM` : '—'],
      aperture: ['光圈', item => item.exif.fNumber ? fmt.aperture(item.exif.fNumber).toUpperCase() : '—'],
      shutter: ['快门', item => item.exif.exposure ? fmt.exposure(item.exif.exposure).toUpperCase() : '—'],
      iso: ['感光度', item => item.exif.iso ? `ISO ${item.exif.iso}` : '—'],
    },
  },
  capture: {
    label: '拍摄',
    fields: {
      takenAt: ['时间', item => (item.exif.takenAt || '').replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1.$2.$3') || '—'],
      location: ['位置', item => item.places?.[geoService] || item.place || '—'],
      coordinates: ['坐标', item => item.exif.latitude != null && item.exif.longitude != null
        ? `${fixedCoordinate(item.exif.latitude)}°, ${fixedCoordinate(item.exif.longitude)}°`
        : '—'],
      source: ['位置来源', item => item.locationSource || '—'],
    },
  },
};

function metaRows(item) {
  return `<div class="photo-info-actions">
    ${Object.entries(INFO_LABELS).map(([key, label]) => `<button type="button" data-edit-photo="${key}" ${canvasLocked ? 'disabled' : ''}>编辑${label}</button>`).join('')}
  </div>` + Object.values(PHOTO_INFO_DICTIONARY).map(group => `
    <section class="meta-group">
      <h3>${group.label}</h3>
      ${Object.values(group.fields).map(([label, value]) => `<div class="meta-row"><span class="meta-label">${label}</span><span class="meta-value">${escapeHtml(String(value(item)))}</span></div>`).join('')}
    </section>`).join('');
}

function closeCanvasInfo() {
  el['canvas-info-panel'].classList.remove('open');
  el['canvas-info-panel'].setAttribute('aria-hidden', 'true');
  el['canvas-info'].setAttribute('aria-expanded', 'false');
}

el['canvas-info'].addEventListener('click', () => {
  const open = !el['canvas-info-panel'].classList.contains('open');
  if (!open) return closeCanvasInfo();
  el['canvas-info-panel'].classList.add('open');
  el['canvas-info-panel'].setAttribute('aria-hidden', 'false');
  el['canvas-info'].setAttribute('aria-expanded', 'true');
});
el['canvas-info-close'].addEventListener('click', closeCanvasInfo);
el.meta.addEventListener('click', event => {
  const type = event.target.closest('[data-edit-photo]')?.dataset.editPhoto;
  if (type && !canvasLocked) {
    closeCanvasInfo();
    openInfoModal(type);
  }
});

async function applyReferenceLocation(file) {
  const item = photos[current];
  if (!item || !file) return;
  const drop = el['info-form'].querySelector('[data-location-drop]');
  const status = el['info-form'].querySelector('[data-location-status]');
  const picker = el['info-form'].querySelector('[data-ref-picker]');
  if (!drop || !status) return;
  drop.classList.add('reading');
  status.textContent = `正在读取 ${file.name}…`;
  try {
    const referenceExif = await parseExif(file);
    if (referenceExif.latitude == null || referenceExif.longitude == null) {
      status.textContent = '这张参考图也没有 GPS 信息，请换一张。';
      return;
    }
    el['info-form'].elements.namedItem('latitude').value = fixedCoordinate(referenceExif.latitude);
    el['info-form'].elements.namedItem('longitude').value = fixedCoordinate(referenceExif.longitude);
    el['info-form'].elements.namedItem('place').value = '';
    pendingLocationSource = file.name;
    updateResolveButton();
    status.textContent = `已读取 ${file.name} 的位置，请保存修改`;
  } catch {
    status.textContent = '无法读取参考图，请使用带 GPS 的原始照片。';
  } finally {
    drop.classList.remove('reading');
    if (picker) picker.value = '';
  }
}

function escapeHtml(s) { return s.replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }

function hasCoordinatePair(item) {
  const latitude = item?.exif?.latitude;
  const longitude = item?.exif?.longitude;
  return latitude !== '' && longitude !== ''
    && latitude != null && longitude != null
    && Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude));
}

function locationModeShowsPlace(settings = displaySettings) {
  return (settings.locationDisplayMode || 'both') !== 'coordinates';
}

function locationModeShowsCoordinates(settings = displaySettings) {
  return (settings.locationDisplayMode || 'both') !== 'place';
}

function locationContent(item, settings = displaySettings) {
  const { latitude: lat, longitude: lng } = item.exif;
  const place = String(item.places?.[settings.locationService] || item.place || '').trim();
  const hasCoordinates = hasCoordinatePair(item);
  return {
    missing: !place || !hasCoordinates,
    hasPlace: Boolean(place),
    hasCoordinates,
    place: place || '点击补充位置文本',
    coordinates: hasCoordinates
      ? `${fmt.coord(lat, 'N', 'S')}, ${fmt.coord(lng, 'E', 'W')}`
      : '点击补充坐标',
  };
}

function applyLocationVisibility(root, item, settings = displaySettings) {
  const artboard = root.querySelector('.artboard');
  const caption = root.querySelector('.caption');
  if (!artboard || !caption) return;
  const hidden = settings.locationVisible === false;
  const content = item ? locationContent(item, settings) : null;
  const showPlace = !hidden && locationModeShowsPlace(settings) && (!canvasLocked || content?.hasPlace);
  const showCoordinates = !hidden && locationModeShowsCoordinates(settings) && (!canvasLocked || content?.hasCoordinates);
  artboard.classList.toggle('location-hidden', !showPlace && !showCoordinates);
  caption.hidden = !showPlace && !showCoordinates;
  if (!hidden && item) {
    caption.classList.toggle('missing-location', content.missing);
    const place = caption.querySelector('.place');
    const coordinates = caption.querySelector('.coordinates');
    place.textContent = content.place;
    coordinates.textContent = content.coordinates;
    place.hidden = !showPlace;
    coordinates.hidden = !showCoordinates;
  }
}

function slotMarkup(type, item, index, total = photos.length, settings = displaySettings, slot = 'topLeft') {
  const data = slotData(type, item, index, total, settings, fmt, slot);
  if (data.type === 'hidden' || (canvasLocked && data.missing)) return '';
  if (data.type === 'logo') return logoMarkup(selectedLogoUrl(settings), settings.logoShareQr && activeCollection().sharePath ? shareQrUrl(activeCollection().sharePath) : '');
  return `${data.label ? `<span class="technical-label">${escapeHtml(data.label)}</span>` : ''}${data.lines.map(line => `<span class="technical-value">${escapeHtml(line)}</span>`).join('')}`;
}

function slotIsHidden(type, item, index, settings, slot) {
  const data = slotData(type, item, index, photos.length, settings, fmt, slot);
  return data.type === 'hidden' || (canvasLocked && data.missing);
}

function updateDisplaySlots(item, index = current, root = activeSlide, settings = displaySettings) {
  const sharePath = activeCollection().sharePath;
  if (settings.logoShareQr && sharePath && !shareQrUrl(sharePath)) {
    prepareShareQr(sharePath).then(() => {
      if (root?.isConnected && photos[current] === item && activeCollection().sharePath === sharePath) updateDisplaySlots(item, index, root, settings);
    }).catch(error => console.warn('分享二维码生成失败', error));
  }
  for (const [slot, selector] of Object.entries({
    topLeft: '.slot-top-left', topRight: '.slot-top-right',
    bottomLeft: '.slot-bottom-left', bottomRight: '.slot-bottom-right',
  })) {
    const target = root.querySelector(selector);
    if (!target) continue;
    const type = settings[slot];
    target.dataset.content = type;
    target.innerHTML = slotMarkup(type, item, index, photos.length, settings, slot);
    target.hidden = slotIsHidden(type, item, index, settings, slot);
  }
  applyLocationVisibility(root, item, settings);
}

function fitPhotoStage(root) {
  const artboard = root.querySelector('.artboard');
  const technical = root.querySelector('.technical');
  if (!artboard || !technical) return;
  const artboardRect = artboard.getBoundingClientRect();
  const technicalRect = technical.getBoundingClientRect();
  if (!artboardRect.height) return;
  const contentBottom = technicalRect.bottom - artboardRect.top;
  const breathingRoom = artboardRect.height * .014;
  const top = Math.max(14.6, (contentBottom + breathingRoom) / artboardRect.height * 100);
  artboard.style.setProperty('--photo-stage-top', `${top}%`);
}

function updateCropMode(item) {
  const stage = el.photo.parentElement;
  const artboard = stage.closest('.artboard');
  stage.classList.remove('expanded');
  artboard.classList.remove('expanded-photo', 'feathered');
  fitPhotoStage(activeSlide);
  const imageWidth = el.photo.naturalWidth || item.width;
  const imageHeight = el.photo.naturalHeight || item.height;
  const cropped = needsCrop(stage, imageWidth, imageHeight);
  normalizeCrop(item);
  item.cropEnabled = cropped;
  const expanded = cropped && item.cropMode === 'expanded';
  stage.classList.toggle('expanded', expanded);
  artboard.classList.toggle('expanded-photo', expanded);
  artboard.classList.toggle('feathered', expanded);
  el.photo.classList.toggle('crop-pan', cropped);
  if (cropped) applyCropPosition(item);
  else clearCropVariables(el.photo);
  el['crop-hint'].hidden = canvasLocked || !cropped;
  el['crop-hint'].textContent = expanded ? '上下左右拖动调整取景' : '上下拖动调整取景';
  el['crop-mode-control'].hidden = !cropped;
  el['crop-mode-control'].classList.toggle('expanded', expanded);
  el['crop-mode-control'].setAttribute('aria-label', expanded ? '切换为标准窗口' : '切换为扩展背景');
  el['crop-mode-control'].title = expanded ? '切换为标准窗口' : '切换为扩展背景';
}

function cropGeometry(item) {
  const stage = el.photo.parentElement;
  const imageWidth = el.photo.naturalWidth || item.width;
  const imageHeight = el.photo.naturalHeight || item.height;
  return cropLayout(item, stage, imageWidth, imageHeight);
}

function applyCropPosition(item) {
  applyCropVariables(el.photo, cropGeometry(item));
}

let cropDrag = null;
let cropDragMoved = false;
let suppressInfoClickUntil = 0;
el.photo.addEventListener('pointerdown', event => {
  const item = photos[current];
  if (canvasLocked || !item || !el.photo.classList.contains('crop-pan')) return;
  event.preventDefault();
  const geometry = cropGeometry(item);
  cropDragMoved = false;
  cropDrag = { item, startX: event.clientX, startY: event.clientY, startCropX: item.cropX, startCropY: item.cropY, overflowX: geometry.overflowX, overflowY: geometry.overflowY };
  el.photo.classList.add('dragging');
});
window.addEventListener('pointermove', event => {
  if (!cropDrag) return;
  event.preventDefault();
  const deltaX = event.clientX - cropDrag.startX;
  const deltaY = event.clientY - cropDrag.startY;
  if (Math.abs(deltaX) + Math.abs(deltaY) > 4) cropDragMoved = true;
  if (cropDrag.overflowX > 0) cropDrag.item.cropX = Math.max(0, Math.min(100, cropDrag.startCropX - deltaX / cropDrag.overflowX * 100));
  if (cropDrag.overflowY > 0) cropDrag.item.cropY = Math.max(0, Math.min(100, cropDrag.startCropY - deltaY / cropDrag.overflowY * 100));
  applyCropPosition(cropDrag.item);
}, { passive: false });
async function finishCrop(event) {
  if (!cropDrag) return;
  const { item, startCropX, startCropY } = cropDrag;
  cropDrag = null;
  if (cropDragMoved) suppressInfoClickUntil = Date.now() + 300;
  el.photo.classList.remove('dragging');
  if (!cropDragMoved || !photos.includes(item)) return;
  try { await savePhoto(item); }
  catch {
    Object.assign(item, { cropX: startCropX, cropY: startCropY });
    if (photos[current] === item) applyCropPosition(item);
    notifyWorkspace('取景未保存，请检查浏览器存储后重试。', { error: true });
  }
}
window.addEventListener('pointerup', finishCrop);
window.addEventListener('pointercancel', finishCrop);
window.addEventListener('resize', () => {
  const item = photos[current];
  if (item) updateCropMode(item);
  applyPreviewCropPositions();
});
document.fonts?.ready.then(() => {
  const item = photos[current];
  if (item) updateCropMode(item);
  applyPreviewCropPositions();
});
el.photo.addEventListener('dragstart', event => event.preventDefault());

const placeResolutionTasks = new Map();

async function resolveCoordinates(service, lat, lng) {
  const key = service === 'amap' ? el['amap-key'].value.trim() : el['opencage-key'].value.trim();
  if (key) {
    try {
      const url = service === 'amap'
        ? `https://restapi.amap.com/v3/geocode/regeo?key=${encodeURIComponent(key)}&location=${lng},${lat}&extensions=base`
        : `https://api.opencagedata.com/geocode/v1/json?q=${encodeURIComponent(`${lat},${lng}`)}&key=${encodeURIComponent(key)}&language=en&no_annotations=1&no_record=1`;
      const response = await fetch(url, {signal: AbortSignal.timeout(12000)});
      const data = await response.json();
      const place = service === 'amap'
        ? (data.status === '1' ? data.regeocode?.formatted_address : '')
        : (data.status?.code === 200 ? data.results?.[0]?.formatted : '');
      if (!response.ok || !place) throw new Error('个人 API Key 解析失败');
      return place;
    } catch (error) {
      if (!cloudUser) throw new Error('个人 API Key 解析失败，请检查 Key 或友间登录');
    }
  }
  if (!cloudUser) throw new Error('请填写个人 API Key 或友间登录后解析');
  const owner = cloudUser.id;
  try {
    const data = await cloudAccountRepository.request('/geocode/reverse', {
      method: 'POST', body: JSON.stringify({service, latitude: Number(lat).toFixed(6), longitude: Number(lng).toFixed(6)}),
    });
    if (cloudUser?.id !== owner) throw new Error('账户已变更，请重新解析');
    geocodeQuota = data.quota; renderGeocodeQuota();
    return data.place;
  } catch (error) { refreshGeocodeQuota(); throw error; }
}

async function updatePlace() {
  const item = photos[current];
  if (!item) return;
  const service = geoService;
  const previousService = item.placeService;
  item.place = item.places?.[service] || ((!previousService || previousService === service) ? item.place : '') || '';
  item.placeService = service;
  item.placeEdited = Boolean(item.placeEditedByService?.[service]);
  const { latitude: lat, longitude: lng } = item.exif;
  applyLocationVisibility(activeSlide, item);
  if (!hasCoordinatePair(item)) return;
  if (!locationModeShowsPlace()) return;
  if (item.placeEditedByService?.[service]) return;
  const key = service === 'amap' ? el['amap-key'].value.trim() : el['opencage-key'].value.trim();
  if (item.place) return;
  if (!navigator.onLine || (!key && !cloudUser)) return;
  const owner = cloudUser?.id;
  const taskKey = `${item.id}:${service}:${lat}:${lng}`;
  if (placeResolutionTasks.has(taskKey)) return placeResolutionTasks.get(taskKey);
  const task = (async () => {
    try {
      const resolved = await resolveCoordinates(service, lat, lng);
      if (cloudUser?.id !== owner) return;
      if (!photos.includes(item) || !resolved || item.placeEditedByService[service] || item.exif.latitude !== lat || item.exif.longitude !== lng) return;
      item.places[service] = resolved;
      item.place = resolved;
      await savePhoto(item);
      if (photos[current] === item && geoService === service) {
        updateDisplaySlots(item);
        updateCropMode(item);
        el.meta.innerHTML = `<div class="photo-info-actions">
    ${Object.entries(INFO_LABELS).map(([key, text]) => `<button type="button" data-edit-photo="${key}">编辑${text}</button>`).join('')}
  </div>` + metaRows(item);
      }
    } catch (error) {
      console.warn('位置解析失败', error.message);
      if (photos[current] === item && geoService === service) {
        applyLocationVisibility(activeSlide, item);
        el.place.textContent = error.message || '位置解析失败，请稍后重试';
      }
    } finally {
      placeResolutionTasks.delete(taskKey);
    }
  })();
  placeResolutionTasks.set(taskKey, task);
  return task;
}

function applyService(service, { persist = true, resolvePlace = true } = {}) {
  const changed = displaySettings.locationService !== service;
  geoService = service;
  displaySettings.locationService = service;
  if (persist && changed) saveActiveDisplaySettings();
  document.querySelectorAll('.service-option').forEach(button => button.classList.toggle('active', button.dataset.service === service));
  el['service-key-amap'].hidden = service !== 'amap';
  el['service-key-opencage'].hidden = service !== 'opencage';
  if (resolvePlace && photos.length) updatePlace();
}

const SLOT_LABELS = { topLeft: '左上', topRight: '右上', bottomLeft: '左下', bottomRight: '右下', locationBar: '位置栏' };
const layoutPresets = {
  classic: { topLeft: 'camera', topRight: 'exposure', bottomLeft: 'page', bottomRight: 'logo', locationVisible: true },
  clean: { topLeft: 'hidden', topRight: 'hidden', bottomLeft: 'hidden', bottomRight: 'hidden', locationVisible: false },
  story: { topLeft: 'takenAt', topRight: 'hidden', bottomLeft: 'page', bottomRight: 'logo', locationVisible: false },
};
let displayDraft = null;
let openPickerSlot = '';
let openConfigSlot = '';
let pendingDuplicate = null;

function displayConfigMarkup(slot, type) {
  if (openConfigSlot !== slot) return '';
  if (type === 'logo') return `
    <div class="slot-config logo-config">
      <div class="logo-choice-strip" role="radiogroup" aria-label="选择 LOGO">
        <button type="button" data-logo-id="" aria-label="默认 LOGO" aria-checked="${!displayDraft.customLogoEnabled}" class="${!displayDraft.customLogoEnabled ? 'active' : ''}"><img src="${logoUrl}" alt=""></button>
        ${customLogos.map((logo, index) => `<button type="button" data-logo-id="${logo.id}" aria-label="自定义 LOGO ${index + 1}" aria-checked="${displayDraft.customLogoEnabled && displayDraft.customLogoId === logo.id}" class="${displayDraft.customLogoEnabled && displayDraft.customLogoId === logo.id ? 'active' : ''}"><img src="${logo.url}" alt=""></button>`).join('')}
        <button class="logo-add-choice" type="button" data-add-logo aria-label="新增 LOGO" title="新增 LOGO"><span>＋</span></button>
      </div>
      ${activeCollection().sharePath ? `<label class="logo-share-setting"><input type="checkbox" data-logo-share-qr${displayDraft.logoShareQr ? ' checked' : ''}><span>在 LOGO 右侧展示分享二维码</span></label>` : ''}
    </div>`;
  if (type === 'location') return `
    <div class="slot-config location-config">
      <div class="location-display-options" role="radiogroup" aria-label="位置展示内容">
        ${[['place', '位置文本'], ['coordinates', '经纬度'], ['both', '两者都展示']].map(([mode, label]) => `<label><input type="radio" name="${slot}-location-display" data-location-display="${mode}"${(displayDraft.locationDisplayMode || 'both') === mode ? ' checked' : ''}><span>${label}</span></label>`).join('')}
      </div>
      ${(displayDraft.locationDisplayMode || 'both') === 'coordinates' ? '' : `<div class="location-service-options" role="radiogroup" aria-label="位置解析服务">
        <label><input type="radio" name="location-service" data-location-service="amap"${displayDraft.locationService === 'amap' ? ' checked' : ''}><span>中文 · 高德</span></label>
        <label><input type="radio" name="location-service" data-location-service="opencage"${displayDraft.locationService === 'opencage' ? ' checked' : ''}><span>English · OpenCage</span></label>
      </div>`}
    </div>`;
  const options = displayDraft.slotOptions[slot];
  if (type === 'camera') return `
    <div class="slot-config"><label><input type="checkbox" data-setting="${slot}.camera.includeLens"${options.camera.includeLens ? ' checked' : ''}><span>镜头信息显示在第二行</span></label></div>`;
  if (type === 'exposure') return `
    <div class="slot-config exposure-config">
      ${[['focalLength','焦距'],['aperture','光圈'],['shutter','快门'],['iso','ISO']].map(([key, label]) => `<label><input type="checkbox" data-setting="${slot}.exposure.${key}"${options.exposure[key] ? ' checked' : ''}><span>${label}</span></label>`).join('')}
    </div>`;
  if (type === 'takenAt') return `
    <div class="slot-config time-config" role="radiogroup" aria-label="时间展示精度">
      <label><input type="radio" name="${slot}-time-precision" data-setting="${slot}.takenAt.precision" value="date"${options.takenAt.precision === 'date' ? ' checked' : ''}><span>仅日期</span></label>
      <label><input type="radio" name="${slot}-time-precision" data-setting="${slot}.takenAt.precision" value="datetime"${options.takenAt.precision === 'datetime' ? ' checked' : ''}><span>完整时间</span></label>
    </div>`;
  return '';
}

function displayPickerMarkup(slot) {
  if (openPickerSlot !== slot) return '';
  if (slot === 'locationBar') {
    const current = displayDraft.locationVisible === false ? 'hidden' : 'location';
    return `<div class="property-picker location-picker">
      ${[['location', '位置'], ['hidden', '隐藏']].map(([type, label]) => `<button type="button" data-property="${type}" data-slot="${slot}"${current === type ? ' class="active"' : ''}>${label}</button>`).join('')}
    </div>`;
  }
  return `<div class="property-picker">${Object.entries(PROPERTY_LABELS).map(([type, label]) => {
    const owners = SLOT_KEYS.filter(key => key !== slot && displayDraft[key] === type);
    const classes = [displayDraft[slot] === type ? 'active' : '', owners.length && type !== 'hidden' ? 'occupied' : ''].filter(Boolean).join(' ');
    return `<button type="button" data-property="${type}" data-slot="${slot}"${classes ? ` class="${classes}"` : ''}>${label}</button>`;
  }).join('')}</div>`;
}

function duplicateConfirmationMarkup(slot) {
  if (pendingDuplicate?.slot !== slot) return '';
  return `<div class="slot-duplicate-confirm" role="alert">
    <span>“${PROPERTY_LABELS[pendingDuplicate.type]}”已在画布中展示，是否仍要重复展示？</span>
    <div><button type="button" data-cancel-duplicate>取消</button><button type="button" data-confirm-duplicate>确认展示</button></div>
  </div>`;
}

function renderDisplaySettings() {
  for (const button of document.querySelectorAll('[data-layout-preset]')) {
    const selected = Object.entries(layoutPresets[button.dataset.layoutPreset])
      .every(([key, value]) => displayDraft[key] === value);
    button.setAttribute('aria-pressed', String(selected));
  }
  el['display-settings-list'].innerHTML = `
    ${SLOT_KEYS.map(slot => {
      const type = displayDraft[slot];
      const configurable = type === 'camera' || type === 'exposure' || type === 'takenAt' || type === 'location' || type === 'logo';
      return `<section class="display-setting-row" data-row="${slot}">
        <div class="setting-copy"><span>${SLOT_LABELS[slot]}</span><strong>${PROPERTY_LABELS[type]}</strong></div>
        <div class="setting-actions">${configurable ? `<button type="button" data-config="${slot}">设置</button>` : ''}<button type="button" data-switch="${slot}">切换</button></div>
        ${displayConfigMarkup(slot, type)}${displayPickerMarkup(slot)}${duplicateConfirmationMarkup(slot)}
      </section>`;
    }).join('')}
    <section class="display-setting-row location-setting" data-row="locationBar">
      <div class="setting-copy"><span>位置栏</span><strong>${displayDraft.locationVisible === false ? '隐藏' : '位置'}</strong></div>
      <div class="setting-actions">${displayDraft.locationVisible === false ? '' : `<button type="button" data-config="locationBar">设置</button>`}<button type="button" data-switch="locationBar">切换</button></div>
      ${displayDraft.locationVisible === false ? '' : displayConfigMarkup('locationBar', 'location')}${displayPickerMarkup('locationBar')}
    </section>
    <section class="display-setting-row long-photo-default-setting" data-row="longPhotoDefaultMode">
      <div class="setting-copy"><span>导入长图</span><strong>默认展示方式</strong></div>
      <div class="long-photo-mode-options" role="radiogroup" aria-label="导入长图默认展示方式">
        ${[['window', '标准'], ['expanded', '扩展']].map(([mode, label]) => `<label><input type="radio" name="long-photo-default-mode" data-long-photo-mode="${mode}"${(displayDraft.longPhotoDefaultMode || 'window') === mode ? ' checked' : ''}><span>${label}</span></label>`).join('')}
      </div>
    </section>`;
}

const layoutPreview = document.querySelector('.layout-preview');
const layoutCanvas = layoutPreview.querySelector('.layout-preview-canvas');

function previewDisplayDraft() {
  const item = photos[current];
  layoutPreview.hidden = !item;
  if (!item) {
    layoutCanvas.replaceChildren();
    return;
  }
  const sharePath = activeCollection().sharePath;
  layoutCanvas.innerHTML = createReadonlyCanvas({ ...item, content_url: item.url }, current, photos.length, displayDraft, {
    logoUrl: selectedLogoUrl(displayDraft),
    qrUrl: sharePath ? shareQrUrl(sharePath) : '',
  });
  layoutReadonlyCanvas(layoutCanvas, item);
}

new ResizeObserver(() => {
  if (el['display-modal'].classList.contains('open') && photos[current]) layoutReadonlyCanvas(layoutCanvas, photos[current]);
}).observe(layoutCanvas);

function openDisplayModal() {
  displayDraft = cloneDisplaySettings(displaySettings);
  openPickerSlot = '';
  openConfigSlot = '';
  pendingDuplicate = null;
  renderDisplaySettings();
  el['display-modal'].classList.add('open');
  el['display-modal'].setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  previewDisplayDraft();
}

function closeDisplayModal() {
  el['display-modal'].classList.remove('open');
  el['display-modal'].setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
  displayDraft = null;
  layoutCanvas.replaceChildren();
}

el.customize.addEventListener('click', openDisplayModal);
document.querySelector('.layout-presets').addEventListener('click', event => {
  const preset = layoutPresets[event.target.closest('[data-layout-preset]')?.dataset.layoutPreset];
  if (!preset || !displayDraft) return;
  Object.assign(displayDraft, preset);
  openPickerSlot = openConfigSlot = '';
  pendingDuplicate = null;
  renderDisplaySettings();
  previewDisplayDraft();
});
el['display-modal-close'].addEventListener('click', () => closeDisplayModal());
el['display-cancel'].addEventListener('click', () => closeDisplayModal());
document.querySelector('.display-modal-backdrop').addEventListener('click', () => closeDisplayModal());
el['display-settings-list'].addEventListener('click', event => {
  const config = event.target.closest('[data-config]');
  const switcher = event.target.closest('[data-switch]');
  const property = event.target.closest('[data-property]');
  const service = event.target.closest('[data-location-service]');
  const logoChoice = event.target.closest('[data-logo-id]');
  const addLogo = event.target.closest('[data-add-logo]');
  const confirmDuplicate = event.target.closest('[data-confirm-duplicate]');
  const cancelDuplicate = event.target.closest('[data-cancel-duplicate]');
  if (addLogo) {
    closeDisplayModal();
    openUserModal();
    showUserPanel('logo');
    return;
  } else if (logoChoice) {
    displayDraft.customLogoId = logoChoice.dataset.logoId;
    displayDraft.customLogoEnabled = Boolean(logoChoice.dataset.logoId);
    previewDisplayDraft();
  } else if (confirmDuplicate && pendingDuplicate) {
    const { slot, type } = pendingDuplicate;
    displayDraft[slot] = type;
    pendingDuplicate = null;
    openPickerSlot = '';
    previewDisplayDraft();
  } else if (cancelDuplicate) {
    pendingDuplicate = null;
  } else if (config) {
    pendingDuplicate = null;
    openConfigSlot = openConfigSlot === config.dataset.config ? '' : config.dataset.config;
    openPickerSlot = '';
  } else if (switcher) {
    pendingDuplicate = null;
    openPickerSlot = openPickerSlot === switcher.dataset.switch ? '' : switcher.dataset.switch;
    openConfigSlot = '';
  } else if (property && !property.disabled) {
    const slot = property.dataset.slot;
    const type = property.dataset.property;
    if (slot === 'locationBar') {
      displayDraft.locationVisible = type !== 'hidden';
      pendingDuplicate = null;
      openPickerSlot = '';
      openConfigSlot = '';
      previewDisplayDraft();
      renderDisplaySettings();
      return;
    }
    const owners = SLOT_KEYS.filter(key => key !== slot && displayDraft[key] === type);
    if (displayDraft[slot] === type) {
      pendingDuplicate = null;
      openPickerSlot = '';
    } else if (owners.length && type !== 'hidden') {
      pendingDuplicate = { slot, owners, type };
    } else {
      displayDraft[slot] = type;
      pendingDuplicate = null;
      openPickerSlot = '';
      openConfigSlot = '';
      previewDisplayDraft();
    }
  } else if (service) {
    displayDraft.locationService = service.dataset.locationService;
    previewDisplayDraft();
  } else return;
  renderDisplaySettings();
});
el['display-settings-list'].addEventListener('change', async event => {
  if (event.target.matches('[data-logo-share-qr]')) {
    const checkbox = event.target;
    const collection = activeCollection();
    const draft = displayDraft;
    if (!checkbox.checked) { displayDraft.logoShareQr = false; previewDisplayDraft(); return; }
    checkbox.disabled = true;
    try {
      if (!collection.sharePath) throw new Error('请先发布相册');
      await prepareShareQr(collection.sharePath);
      if (displayDraft === draft && activeCollectionId === collection.id) { draft.logoShareQr = true; previewDisplayDraft(); }
    } catch (error) {
      checkbox.checked = false;
      showAccountMessage(`无法生成分享二维码：${error.message}`, true);
    } finally { checkbox.disabled = false; }
    return;
  }
  const longPhotoMode = event.target.dataset.longPhotoMode;
  if (longPhotoMode && event.target.checked) {
    displayDraft.longPhotoDefaultMode = longPhotoMode;
    renderDisplaySettings();
    return;
  }
  const locationDisplay = event.target.dataset.locationDisplay;
  if (locationDisplay && event.target.checked) {
    displayDraft.locationDisplayMode = locationDisplay;
    previewDisplayDraft();
    renderDisplaySettings();
    return;
  }
  const path = event.target.dataset.setting?.split('.');
  if (!path) return;
  displayDraft.slotOptions[path[0]][path[1]][path[2]] = event.target.type === 'checkbox'
    ? event.target.checked
    : event.target.value;
  previewDisplayDraft();
});
el['display-apply'].addEventListener('click', () => {
  const nextSettings = cloneDisplaySettings(displayDraft);
  const previousSettings = displaySettings;
  const changed = JSON.stringify(nextSettings) !== JSON.stringify(previousSettings);
  displaySettings = nextSettings;
  if (changed) {
    try { saveActiveDisplaySettings(); }
    catch {
      displaySettings = previousSettings;
      activeCollection().settings = cloneDisplaySettings(previousSettings);
      notifyWorkspace('排版未保存，请检查存储空间后重试。', { error: true });
      return;
    }
  }
  applyService(displaySettings.locationService, { persist: false });
  if (photos.length) show(current);
  closeDisplayModal();
  if (changed) notifyWorkspace('已应用排版');
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || photoSorter.isOpen()) return;
  if (el['share-modal'].classList.contains('open')) closeShareModal();
  else if (el['sync-confirm-modal'].classList.contains('open')) closeSyncConfirmation();
  else if (el['collection-delete-modal'].classList.contains('open')) closeCollectionDeleteConfirmation();
  else if (el['collection-settings-modal'].classList.contains('open')) closeCollectionSettings();
  else if (el['collection-modal'].classList.contains('open')) closeCollectionForm();
  else if (el['delete-modal'].classList.contains('open')) closeDeleteModal();
  else if (el['display-modal'].classList.contains('open')) closeDisplayModal();
  else if (el['user-modal'].classList.contains('open')) closeUserModal();
  else if (el['info-modal'].classList.contains('open')) closeInfoModal();
  else if (el['canvas-info-panel'].classList.contains('open')) closeCanvasInfo();
  else if (el['canvas-sync-panel'].classList.contains('open')) closeSyncPanel();
});

let modalFocusOrigin;
let focusedModal;
new MutationObserver(() => {
  const modal = app.querySelector('.open > [aria-modal="true"]');
  if (modal === focusedModal) return;
  if (modal && !focusedModal) modalFocusOrigin = document.activeElement;
  focusedModal = modal;
  document.querySelector('.shell').inert = Boolean(modal);
  const diagnostics = document.querySelector('.debug-tools');
  if (diagnostics) diagnostics.inert = Boolean(modal);
  if (modal) {
    modal.tabIndex = -1;
    if (!modal.contains(document.activeElement)) modal.focus({ preventScroll: true });
  } else if (modalFocusOrigin?.isConnected && !modalFocusOrigin.closest('[aria-hidden="true"]')) {
    modalFocusOrigin.focus({ preventScroll: true });
    modalFocusOrigin = null;
  }
}).observe(app, { attributes: true, subtree: true, attributeFilter: ['aria-hidden'] });

document.addEventListener('keydown', event => {
  if (event.key !== 'Tab' || !focusedModal) return;
  const candidates = [...focusedModal.querySelectorAll(
    'button, input, select, textarea, a[href], summary, [tabindex="0"]',
  )].filter(node => !node.disabled && node.getClientRects().length && node.tabIndex >= 0);
  const first = candidates[0], last = candidates.at(-1);
  if (!first) { event.preventDefault(); return; }
  if (!candidates.includes(document.activeElement) || (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
});

let photoSwitchToken = 0;
const activeSlide = document.querySelector('.active-slide');

function previewSlide(item, index) {
  const { place, coordinates, missing, hasPlace, hasCoordinates } = locationContent(item);
  const showPlace = displaySettings.locationVisible !== false
    && locationModeShowsPlace() && (!canvasLocked || hasPlace);
  const showCoordinates = displaySettings.locationVisible !== false
    && locationModeShowsCoordinates() && (!canvasLocked || hasCoordinates);
  const locationHidden = !showPlace && !showCoordinates;
  const topLeftHidden = slotIsHidden(displaySettings.topLeft, item, index, displaySettings, 'topLeft');
  const topRightHidden = slotIsHidden(displaySettings.topRight, item, index, displaySettings, 'topRight');
  const bottomLeftHidden = slotIsHidden(displaySettings.bottomLeft, item, index, displaySettings, 'bottomLeft');
  const bottomRightHidden = slotIsHidden(displaySettings.bottomRight, item, index, displaySettings, 'bottomRight');
  return `
    <div class="carousel-slide preview-slide" data-index="${index}" aria-hidden="true">
      <div class="artboard-frame">
        <article class="artboard${locationHidden ? ' location-hidden' : ''}">
          <div class="technical">
            <div class="display-slot technical-item slot-top-left" data-content="${displaySettings.topLeft}"${topLeftHidden ? ' hidden' : ''}>${slotMarkup(displaySettings.topLeft, item, index, photos.length, displaySettings, 'topLeft')}</div>
            <div class="display-slot technical-item technical-settings slot-top-right" data-content="${displaySettings.topRight}"${topRightHidden ? ' hidden' : ''}>${slotMarkup(displaySettings.topRight, item, index, photos.length, displaySettings, 'topRight')}</div>
          </div>
          <div class="photo-stage">
            <img class="preview-photo" src="${escapeHtml(item.url)}" alt="" draggable="false" />
          </div>
          <div class="caption${missing ? ' missing-location' : ''}"${locationHidden ? ' hidden' : ''}><p class="place"${showPlace ? '' : ' hidden'}>${escapeHtml(place)}</p><p class="coordinates"${showCoordinates ? '' : ' hidden'}>${escapeHtml(coordinates)}</p></div>
          <div class="display-slot corner-slot slot-bottom-left" data-content="${displaySettings.bottomLeft}"${bottomLeftHidden ? ' hidden' : ''}>${slotMarkup(displaySettings.bottomLeft, item, index, photos.length, displaySettings, 'bottomLeft')}</div>
          <div class="display-slot corner-slot slot-bottom-right" data-content="${displaySettings.bottomRight}"${bottomRightHidden ? ' hidden' : ''}>${slotMarkup(displaySettings.bottomRight, item, index, photos.length, displaySettings, 'bottomRight')}</div>
        </article>
      </div>
    </div>`;
}

function applyPreviewCropPositions() {
  el['carousel-track'].querySelectorAll('.preview-slide').forEach(slide => {
    const item = photos[Number(slide.dataset.index)];
    const stage = slide.querySelector('.photo-stage');
    const artboard = slide.querySelector('.artboard');
    const image = slide.querySelector('.preview-photo');
    if (!item || !stage || !artboard || !image) return;

    stage.classList.remove('expanded');
    artboard.classList.remove('expanded-photo', 'feathered');
    image.classList.remove('cropped');
    image.style.cssText = '';
    fitPhotoStage(slide);

    const imageWidth = item.width;
    const imageHeight = item.height;
    const cropped = needsCrop(stage, imageWidth, imageHeight);
    if (!cropped) return;

    const expanded = item.cropMode === 'expanded';
    stage.classList.toggle('expanded', expanded);
    artboard.classList.toggle('expanded-photo', expanded);
    artboard.classList.toggle('feathered', expanded);
    image.classList.add('cropped');
    applyInlineCrop(image, cropLayout(item, stage, imageWidth, imageHeight));
  });
}

function createPreviewSlide(item, index) {
  const template = document.createElement('template');
  template.innerHTML = previewSlide(item, index).trim();
  return template.content.firstElementChild;
}

const carousel = createWindowedCarousel({
  track: el['carousel-track'],
  activeSlide,
  getItems: () => photos,
  getCurrent: () => current,
  renderSlide: createPreviewSlide,
  layoutSlides: applyPreviewCropPositions,
  commit: (index, deferRender) => show(index, { deferRender }),
});

const photoBrowser = document.querySelector('.photo-browser');
const previousPhoto = photoBrowser.querySelector('.photo-prev');
const nextPhoto = photoBrowser.querySelector('.photo-next');
let filmstripPhotos;

function renderFolioNav() {
  photoBrowser.hidden = !photos.length;
  photoBrowser.querySelector('.photo-position').textContent = `${current + 1} / ${photos.length}`;
  previousPhoto.disabled = current === 0;
  nextPhoto.disabled = current >= photos.length - 1;
  const nav = el['folio-nav'];
  if (filmstripPhotos !== photos || nav.children.length !== photos.length) {
    filmstripPhotos = photos;
    nav.replaceChildren(...photos.map((photo, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'folio-segment';
      button.dataset.index = index;
      button.setAttribute('aria-label', `第 ${index + 1} 张，${photo.file.name}`);
      const image = new Image();
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.src = photo.thumbnailUrl || photo.url;
      button.append(image);
      return button;
    }));
  }
  nav.querySelector('[aria-current]')?.removeAttribute('aria-current');
  const selected = nav.children[current];
  selected?.setAttribute('aria-current', 'true');
  if (selected && nav.clientWidth) {
    const left = selected.offsetLeft - nav.clientWidth / 2 + selected.offsetWidth / 2;
    nav.scrollTo({ left, behavior: 'instant' });
  }
}

previousPhoto.addEventListener('click', () => carousel.go(current - 1));
nextPhoto.addEventListener('click', () => carousel.go(current + 1));

function show(index, { deferRender = false } = {}) {
  if (!photos.length) return;
  document.querySelector('.collection-sort').disabled = photos.length < 2;
  const switchToken = ++photoSwitchToken;
  current = (index + photos.length) % photos.length;
  const item = photos[current];
  if (!deferRender) carousel.render();
  const stage = el.photo.parentElement;
  el.photo.classList.add('switching');
  el.photo.classList.remove('crop-pan', 'dragging');
  if (!deferRender) el.photo.classList.remove('ready');
  stage.classList.remove('expanded');
  stage.closest('.artboard').classList.remove('expanded-photo', 'feathered');
  clearCropVariables(el.photo);
  // Update the target slide's variable-height metadata before a cached image
  // can synchronously finish loading and trigger photo-stage measurement.
  updateDisplaySlots(item);
  let switchFinished = false;
  const finishSwitch = () => {
    if (switchFinished || switchToken !== photoSwitchToken) return;
    switchFinished = true;
    updateCropMode(item);
    el.photo.classList.add('ready');
    if (deferRender) carousel.render();
    requestAnimationFrame(() => {
      if (switchToken === photoSwitchToken) el.photo.classList.remove('switching');
    });
  };
  el.photo.onload = finishSwitch;
  el.photo.src = item.url;
  if (el.photo.complete && el.photo.naturalWidth) {
    finishSwitch();
  }
  el.empty.hidden = true;
  activeSlide.querySelector('.artboard').classList.remove('is-empty');
  el.photo.alt = item.file.name;
  el.place.title = canvasLocked ? '' : '点击编辑位置信息';
  el.meta.innerHTML = `<div class="photo-info-actions">
    ${Object.entries(INFO_LABELS).map(([key, text]) => `<button type="button" data-edit-photo="${key}">编辑${text}</button>`).join('')}
  </div>` + metaRows(item);
  renderFolioNav();
  el['export-run'].disabled = exportBusy;
  el['delete-current'].disabled = false;
  el['canvas-lock'].disabled = false;
  el['canvas-info'].disabled = false;
  updatePlace();
}

function addFiles(fileList) {
  if (!fileList.length) return;
  const collectionId = activeCollectionId;
  const cropMode = displaySettings.longPhotoDefaultMode === 'expanded' ? 'expanded' : 'window';
  const files = [...fileList];
  const task = (pendingImports.get(collectionId) || Promise.resolve())
    .then(() => importPhotos(files, collectionId, cropMode))
    .catch(error => {
      console.error('保存照片失败', error);
      notifyWorkspace('无法读取本机存储，请检查浏览器权限或可用空间。', { error: true });
    })
    .finally(() => {
      if (pendingImports.get(collectionId) === task) pendingImports.delete(collectionId);
    });
  pendingImports.set(collectionId, task);
}

async function importPhotos(files, collectionId, cropMode) {
  const collection = collections.find(item => item.id === collectionId);
  if (!collection) return;
  const oldPhotos = new Map((await loadPhotos(collectionId))
    .filter(item => !item.cloudDeleted).map(item => [item.id, item]));
  const importStartedAt = Date.now();
  let added = 0, duplicates = 0, failed = 0, firstNewId;
  for (const [index, source] of files.entries()) {
    notifyWorkspace(`正在导入「${collection.name}」 · ${index + 1} / ${files.length}`, { pending: true });
    let url;
    try {
      if (source.type && !source.type.startsWith('image/') && !isHeic(source)) throw new Error('不支持的图片格式');
      const id = photoId(source, collectionId);
      if (oldPhotos.has(id)) {
        // A prior Safari import may have retained an unreadable file reference.
        try {
          await independentPhotoFile(oldPhotos.get(id).file);
          duplicates++;
          continue;
        } catch { /* Repair the file while keeping its existing edits. */ }
      }
      const file = await independentPhotoFile(source);
      const preview = await createPreview(file);
      url = URL.createObjectURL(preview);
      const image = await loadImage(url);
      const original = (collectionId === activeCollectionId && photos.find(photo => photo.id === id)) || oldPhotos.get(id);
      const thumbnail = await makeThumbnail(preview, 192).then(blob => blob === preview ? null : blob, () => null);
      const item = original ? { ...original, file, thumbnail } : {
        id, collectionId, file, thumbnail, width: image.naturalWidth, height: image.naturalHeight,
        exif: await parseExif(file), places: {}, placeEditedByService: {}, cropX: 50, cropY: 50,
        cropMode, createdAt: importStartedAt + index,
      };
      await savePhoto(item);
      oldPhotos.set(id, item);
      firstNewId ||= id;
      added++;
    } catch (error) {
      failed++;
      console.warn('照片导入失败', error);
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }
  if (added) {
    const cover = collectionCovers.get(collectionId);
    if (cover) URL.revokeObjectURL(cover.url);
    collectionCovers.delete(collectionId);
    renderCollections();
    if (collectionId === activeCollectionId) await restoreArchive(firstNewId);
  }
  const details = [added && `已保存 ${added} 张`, duplicates && `${duplicates} 张已在相册中`,
    failed && `${failed} 张无法读取或保存`].filter(Boolean);
  notifyWorkspace(details.join('，'), { error: Boolean(failed) });
}

el.select.addEventListener('click', () => el.picker.click());
el.empty.addEventListener('click', () => el.picker.click());
el.picker.addEventListener('change', event => {
  addFiles(event.target.files);
  event.target.value = '';
});
el['folio-nav'].addEventListener('click', event => {
  if (carousel.suppressesClick()) return;
  const segment = event.target instanceof Element ? event.target.closest('.folio-segment') : null;
  if (segment) carousel.go(Number(segment.dataset.index));
});
carousel.bindSwipe(
  [el['carousel-viewport']],
  event => event.target instanceof Element && Boolean(!canvasLocked && event.target.closest('.photo.crop-pan')),
);
activeSlide.querySelector('.artboard').addEventListener('click', event => {
  if (canvasLocked || Date.now() < suppressInfoClickUntil) return;
  const slot = event.target.closest('.display-slot');
  const type = slot?.dataset.content || (event.target.closest('.caption') ? 'location' : '');
  if (INFO_FIELDS[type]) openInfoModal(type);
});
document.querySelectorAll('.service-option').forEach(button => button.addEventListener('click', () => applyService(button.dataset.service)));
let cropModeAnimating = false;
el['crop-mode-control'].addEventListener('click', async () => {
  const item = photos[current];
  if (!item || cropModeAnimating) return;
  cropModeAnimating = true;
  const previousCropMode = item.cropMode;
  const stage = el.photo.parentElement;
  const artboard = stage.closest('.artboard');
  const technical = artboard.querySelector('.technical');
  const caption = artboard.querySelector('.caption');
  const styleFrame = (element, properties) => {
    const style = getComputedStyle(element);
    return Object.fromEntries(properties.map(property => [property, style[property]]));
  };
  const stageProperties = ['top', 'right', 'bottom', 'left'];
  const textProperties = ['top', 'right', 'bottom', 'left', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'];
  const imageProperties = ['width', 'height', 'transform'];
  const applyMode = () => {
    item.cropMode = item.cropMode === 'expanded' ? 'window' : 'expanded';
    updateCropMode(item);
  };
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  try {
    if (!reducedMotion && stage.animate) {
      const wasExpanded = item.cropMode === 'expanded';
      if (wasExpanded) {
        artboard.classList.remove('feathered');
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      const before = new Map([
        [stage, styleFrame(stage, stageProperties)],
        [el.photo, styleFrame(el.photo, imageProperties)],
        ...[technical, caption].filter(Boolean).map(element => [element, styleFrame(element, textProperties)]),
      ]);
      applyMode();
      // Geometry and typography padding move without a feather overlay.
      artboard.classList.remove('feathered');
      const animations = [...before].map(([element, first]) => {
        const properties = element === stage ? stageProperties : element === el.photo ? imageProperties : textProperties;
        const last = styleFrame(element, properties);
        return element.animate([first, last], {
          duration: 460,
          easing: 'cubic-bezier(.22,.75,.18,1)',
          fill: 'both',
        });
      });
      await Promise.all(animations.map(animation => animation.finished.catch(() => {})));
      animations.forEach(animation => animation.cancel());
      if (!wasExpanded) {
        artboard.classList.add('feathered');
        await new Promise(resolve => setTimeout(resolve, 400));
      }
    } else {
      applyMode();
    }
    if (photos.includes(item)) await savePhoto(item);
  } catch {
    item.cropMode = previousCropMode;
    if (photos[current] === item) updateCropMode(item);
    notifyWorkspace('取景方式未保存，请检查浏览器存储后重试。', { error: true });
  } finally {
    cropModeAnimating = false;
  }
});
document.addEventListener('keydown', event => {
  if (photoSorter.isOpen()) return;
  if (document.body.classList.contains('modal-open') || (mobileViewport.matches && shell.classList.contains('mobile-library-open'))) return;
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (!photos.length || !['ArrowRight', 'ArrowLeft'].includes(event.key)) return;
  const target = event.target;
  const canvasControl = target instanceof Element && target.closest([
    '.delete-current',
    '.canvas-lock',
    '.crop-mode-control',
    '.canvas-info',
  ].join(','));
  const isEditing = target instanceof HTMLElement && (
    target.isContentEditable ||
    target.matches('input, textarea, select') ||
    (target.matches('button') && !canvasControl)
  );
  if (isEditing) return;
  event.preventDefault();
  const index = current + (event.key === 'ArrowRight' ? 1 : -1);
  if (index >= 0 && index < photos.length) carousel.go(index);
});
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  const overCanvas = event.target.closest('.artboard-wrap') && !document.body.classList.contains('modal-open');
  document.body.classList.toggle('drop-active', Boolean(overCanvas));
  event.dataTransfer.dropEffect = overCanvas ? 'copy' : 'none';
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget?.closest?.('.artboard-wrap')) document.body.classList.remove('drop-active');
});
document.addEventListener('drop', event => {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  document.body.classList.remove('drop-active');
  if (event.target.closest('.artboard-wrap') && !document.body.classList.contains('modal-open')) {
    addFiles(event.dataTransfer.files);
  }
});

async function switchCollection(collectionId, { empty = false } = {}) {
  if (collectionId === activeCollectionId || !collections.some(item => item.id === collectionId)) return;
  photos.forEach(releasePhotoPreview);
  photos = [];
  current = 0;
  activeCollectionId = collectionId;
  displaySettings = cloneDisplaySettings(activeCollection().settings);
  geoService = displaySettings.locationService;
  saveCollections(collections, activeCollectionId);
  renderCollections({ refreshCovers: false });
  if (empty) {
    archiveLoadRevision += 1;
    showEmpty();
  } else {
    await restoreArchive();
  }
}

const shell = document.querySelector('.shell');
const mobileViewport = window.matchMedia('(max-width: 860px)');
if (mobileViewport.matches && !history.state?.stillfolioEditor) shell.classList.add('mobile-library-open');

function openMobileLibrary({ focus = false } = {}) {
  renderCollections({ refreshCovers: false });
  shell.classList.add('mobile-library-open');
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (focus) {
    (el['mobile-collection-list'].querySelector('[aria-current]') || el['mobile-collection-new']).focus({ preventScroll: true });
  }
}

function openMobileEditor() {
  if (mobileViewport.matches && !history.state?.stillfolioEditor) {
    history.pushState({ ...history.state, stillfolioEditor: true }, '');
  }
  shell.classList.remove('mobile-library-open');
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function backToMobileLibrary() {
  if (history.state?.stillfolioEditor) history.back();
  else openMobileLibrary({ focus: true });
}

window.addEventListener('popstate', () => {
  if (!mobileViewport.matches) return;
  if (history.state?.stillfolioEditor) openMobileEditor();
  else openMobileLibrary({ focus: true });
});
mobileViewport.addEventListener('change', event => {
  if (event.matches && !history.state?.stillfolioEditor) openMobileLibrary();
});
el['mobile-library-back'].addEventListener('click', backToMobileLibrary);
el['mobile-collection-list'].addEventListener('click', async event => {
  const option = event.target.closest('[data-collection-id]');
  if (!option) return;
  openMobileEditor();
  await switchCollection(option.dataset.collectionId);
});
el['mobile-collection-new'].addEventListener('click', () => {
  openCollectionForm({ openEditorOnCreate: true });
});

function openCollectionForm({ openEditorOnCreate = false } = {}) {

  el['collection-form'].dataset.openEditorOnCreate = String(openEditorOnCreate);
  el['collection-input'].value = '';
  document.querySelector('#collection-description').value = '';
  document.querySelector('.collection-description-disclosure').open = false;
  el['collection-modal'].classList.add('open');
  el['collection-modal'].setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => {
    el['collection-input'].focus();
    el['collection-input'].select();
  });
}

function closeCollectionForm() {
  el['collection-modal'].classList.remove('open');
  el['collection-modal'].setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
}

function openCollectionSettings() {

  document.querySelector('.collection-settings-actions').hidden = false;
  document.querySelector('.collection-information').hidden = true;
  el['collection-settings-modal'].classList.add('open');
  el['collection-settings-modal'].setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  document.querySelector('.collection-set-cover').hidden = !photos[current];
  requestAnimationFrame(() => el['collection-rename-action'].focus());
}

function closeCollectionSettings() {
  el['collection-settings-modal'].classList.remove('open');
  el['collection-settings-modal'].setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
}

function openCollectionDeleteConfirmation(collectionId = activeCollectionId) {
  const collection = collections.find(item => item.id === collectionId);
  if (!collection) return;
  if (syncTasks.get(collectionId)?.phase === 'running') {
    notifyWorkspace('发布结束后即可删除本机作品集。');
    return;
  }
  closeCollectionSettings();
  closeSyncPanel();
  el['collection-delete-modal'].dataset.collectionId = collection.id;
  document.querySelector('#collection-delete-title').textContent = `删除“${collection.name}”？`;
  document.querySelector('#collection-delete-copy').textContent = '删除当前设备上的相册和照片。已有云端副本可在「云端副本」中管理。';
  el['collection-delete-modal'].classList.add('open');
  el['collection-delete-modal'].setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => el['collection-delete-cancel'].focus());
}

function closeCollectionDeleteConfirmation() {
  el['collection-delete-modal'].classList.remove('open');
  el['collection-delete-modal'].setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
}

el['collection-list'].addEventListener('click', event => {
  const option = event.target.closest('[data-collection-id]');
  if (option) switchCollection(option.dataset.collectionId);
});
el['collection-new'].addEventListener('click', () => openCollectionForm());
document.querySelector('.collection-set-cover').addEventListener('click', () => {
  const collection = activeCollection();
  if (!photos[current]) return;
  const previous = collection.coverPhotoId;
  collection.coverPhotoId = photos[current].id;
  try {
    saveCollections(collections, activeCollectionId);
  } catch {
    collection.coverPhotoId = previous;
    notifyWorkspace('封面未保存，请检查浏览器存储空间。', { error: true });
    return;
  }
  closeCollectionSettings();
  renderCollections();
  notifyWorkspace('已设为作品集封面');
});
el['collection-settings-trigger'].addEventListener('click', openCollectionSettings);
el['collection-settings-close'].addEventListener('click', closeCollectionSettings);
document.querySelector('.collection-settings-backdrop').addEventListener('click', closeCollectionSettings);
el['collection-rename-action'].addEventListener('click', () => {
  document.querySelector('.collection-settings-actions').hidden = true;
  document.querySelector('.collection-information').hidden = false;
  document.querySelector('#collection-information-name').value = activeCollection().name;
  document.querySelector('#collection-information-description').value = activeCollection().description || '';
  document.querySelector('#collection-information-name').focus();
});
document.querySelector('.collection-information-back').addEventListener('click', () => {
  document.querySelector('.collection-information').hidden = true;
  document.querySelector('.collection-settings-actions').hidden = false;
  el['collection-rename-action'].focus();
});
document.querySelector('.collection-information').addEventListener('submit', event => {
  event.preventDefault();
  const name = document.querySelector('#collection-information-name').value.trim();
  if (!name) return document.querySelector('#collection-information-name').focus();
  const description = document.querySelector('#collection-information-description').value.trim();
  const collection = activeCollection();
  if (collection.name !== name || (collection.description || '') !== description) {
    const previous = { name: collection.name, description: collection.description };
    Object.assign(collection, { name, description });
    try { saveCollections(collections, activeCollectionId); }
    catch {
      Object.assign(collection, previous);
      notifyWorkspace('作品集信息未保存，请检查浏览器存储后重试。', { error: true });
      return;
    }
    renderCollections({ refreshCovers: false });
    notifyWorkspace('已保存作品集信息');
  }
  document.querySelector('.collection-information-back').click();
});
el['collection-delete-action'].addEventListener('click', () => openCollectionDeleteConfirmation());
el['collection-delete-cancel'].addEventListener('click', closeCollectionDeleteConfirmation);
document.querySelector('.collection-delete-backdrop').addEventListener('click', closeCollectionDeleteConfirmation);
el['collection-delete-confirm'].addEventListener('click', async () => {
  const collectionId = el['collection-delete-modal'].dataset.collectionId || activeCollectionId;
  el['collection-delete-confirm'].disabled = true;
  try {
    closeCollectionDeleteConfirmation();
    if (await deleteCollection(collectionId)) notifyWorkspace('已删除本机作品集');
  } catch (error) {
    console.error(error);
    notifyWorkspace('作品集删除失败，请重试。', { error: true });
  } finally {
    el['collection-delete-confirm'].disabled = false;
  }
});
el['collection-form-cancel'].addEventListener('click', closeCollectionForm);
document.querySelector('.collection-modal-backdrop').addEventListener('click', closeCollectionForm);
el['collection-form'].addEventListener('submit', async event => {
  event.preventDefault();
  const name = el['collection-input'].value.trim();
  if (!name) return el['collection-input'].focus();
  const openEditorOnCreate = el['collection-form'].dataset.openEditorOnCreate === 'true';
  const collection = createCollection(name, displaySettings);
  collection.description = document.querySelector('#collection-description').value.trim();
  try { saveCollections([...collections, collection], collection.id); }
  catch {
    notifyWorkspace('作品集未保存，请检查浏览器存储空间。', { error: true });
    return;
  }
  collections.push(collection);
  for (const field of searchFields) field.value = '';
  await switchCollection(collection.id, { empty: true });
  closeCollectionForm();
  if (openEditorOnCreate) openMobileEditor();
});
document.addEventListener('click', event => {
  if (!event.target.closest('.canvas-info, .canvas-info-panel')) closeCanvasInfo();
  if (!event.target.closest('.global-sync, .collection-share, .canvas-sync-panel')) closeSyncPanel();
});

function showEmpty() {
  document.querySelector('.collection-sort').disabled = true;
  photoSwitchToken++;
  el.photo.onload = null;
  el.photo.removeAttribute('src');
  el.photo.classList.remove('ready', 'crop-pan', 'dragging', 'switching');
  el.photo.parentElement.classList.remove('expanded');
  el.photo.closest('.artboard').classList.remove('expanded-photo', 'feathered');
  carousel.reset();
  el.empty.hidden = false;
  const caption = el.place.closest('.caption');
  caption.hidden = el.place.hidden = el.coordinates.hidden = false;
  caption.classList.remove('missing-location');
  activeSlide.querySelector('.artboard').classList.remove('location-hidden');
  el.place.removeAttribute('title');
  el.place.textContent = '保存在本机';
  el.coordinates.textContent = '发布时才会上传到云端';
  activeSlide.querySelector('.slot-top-left').innerHTML = '';
  activeSlide.querySelector('.slot-top-right').innerHTML = '';
  activeSlide.querySelector('.slot-bottom-left').textContent = '';
  activeSlide.querySelector('.slot-bottom-right').innerHTML = '';
  el['crop-mode-control'].hidden = true;
  el.photo.parentElement.classList.remove('expanded');
  el.photo.closest('.artboard').classList.remove('expanded-photo', 'feathered');
  photoBrowser.hidden = true;
  el['folio-nav'].replaceChildren();
  activeSlide.querySelector('.artboard').classList.add('is-empty');
  el['export-run'].disabled = true;
  el['delete-current'].disabled = true;
  el['canvas-lock'].disabled = true;
  el['canvas-info'].disabled = true;
  el.meta.innerHTML = '';
  closeCanvasInfo();
}

function openDeleteModal() {
  el['delete-modal'].classList.add('open');
  el['delete-modal'].setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => el['delete-modal-cancel'].focus());
}

function closeDeleteModal() {
  el['delete-modal'].classList.remove('open');
  el['delete-modal'].setAttribute('aria-hidden', 'true');
  document.body.classList.remove('modal-open');
}

async function deleteCurrentPhoto() {
  const item = photos[current];
  if (!item) return;
  const albumId = activeCollectionId;
  try { await removePhoto(item.id); }
  catch (error) {
    console.error(error);
    notifyWorkspace('照片删除失败，请重试。', { error: true });
    return;
  }
  if (albumId !== activeCollectionId) {
    renderCollections();
    return;
  }
  const selected = photos[current];
  releasePhotoPreview(photos.find(photo => photo.id === item.id));
  photos = photos.filter(photo => photo.id !== item.id);
  if (selected !== item) current = Math.max(0, photos.indexOf(selected));
  notifyWorkspace('已删除本机照片');
  renderCollections();
  if (!photos.length) showEmpty();
  else show(Math.min(current, photos.length - 1));
}

el['delete-current'].addEventListener('click', () => {
  if (photos[current]) openDeleteModal();
});
el['delete-modal-cancel'].addEventListener('click', closeDeleteModal);
document.querySelector('.delete-modal-backdrop').addEventListener('click', closeDeleteModal);
el['delete-modal-confirm'].addEventListener('click', async () => {
  closeDeleteModal();
  await deleteCurrentPhoto();
});

function loadImage(src) {
  return new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = src; });
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG export failed')), 'image/png', 1));
}

function exportTypography(canvasWidth) {
  const artboard = activeSlide.querySelector('.artboard');
  const scale = canvasWidth / Math.max(1, artboard.getBoundingClientRect().width);
  const rootRem = parseFloat(getComputedStyle(document.documentElement).fontSize) * scale;
  const metrics = selector => {
    const existing = artboard.querySelector(selector);
    const sample = existing || document.createElement('span');
    if (!existing) {
      sample.className = selector.slice(1);
      sample.style.position = 'absolute';
      artboard.append(sample);
    }
    const style = getComputedStyle(sample);
    const size = parseFloat(style.fontSize) * scale;
    const result = {
      size,
      spacing: parseFloat(style.letterSpacing) * scale || 0,
      weight: style.fontWeight,
      lineHeight: (parseFloat(style.lineHeight) * scale) || size * 1.2,
      marginTop: parseFloat(style.marginTop) * scale || 0,
    };
    if (!existing) sample.remove();
    return result;
  };
  return {
    label: metrics('.technical-label'),
    technical: metrics('.technical-value'),
    place: metrics('.place'),
    coordinates: metrics('.coordinates'),
    counter: metrics('.corner-slot'),
    rootRem,
  };
}

async function renderExport(item, index, { settings, total, sharePath, logoSource, type }) {
  const qrUrl = settings.logoShareQr && sharePath ? await prepareShareQr(sharePath) : '';
  const qrImage = qrUrl ? await loadImage(qrUrl) : null;
  const canvas = document.createElement('canvas');
  canvas.width = 2160;
  canvas.height = 2880;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f5f3ed';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const edge = 180;
  const exportLocation = locationContent(item, settings);
  const exportPlaceVisible = settings.locationVisible !== false
    && locationModeShowsPlace(settings) && exportLocation.hasPlace;
  const exportCoordinatesVisible = settings.locationVisible !== false
    && locationModeShowsCoordinates(settings) && exportLocation.hasCoordinates;
  const locationHidden = !exportPlaceVisible && !exportCoordinatesVisible;
  const topSlotLines = ['topLeft', 'topRight'].map(slot => {
    const data = slotData(settings[slot], item, index, total, settings, fmt, slot);
    return data.type === 'hidden' || data.type === 'logo' || data.missing ? 0 : data.lines.length;
  });
  const extraTopLines = Math.max(0, Math.max(...topSlotLines) - 1);
  const standardStageY = 420 + extraTopLines * (type.technical.lineHeight + type.rootRem * .35);
  const standardStageBottom = locationHidden ? 2546 : 2252;
  const standardStageHeight = standardStageBottom - standardStageY;
  const expanded = item.cropMode === 'expanded' && item.width / item.height < 1800 / standardStageHeight;
  const stage = expanded
    ? { x: edge, y: 190, w: 1800, h: 2356 }
    : { x: edge, y: standardStageY, w: 1800, h: standardStageHeight };
  const image = await loadImage(item.url);
  if (expanded) {
    const scale = Math.max(stage.w / image.naturalWidth, stage.h / image.naturalHeight) * 1.08;
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    const offsetX = (width - stage.w) * ((item.cropX ?? 50) / 100);
    const offsetY = (height - stage.h) * ((item.cropY ?? 50) / 100);
    ctx.save();
    ctx.beginPath();
    ctx.rect(stage.x, stage.y, stage.w, stage.h);
    ctx.clip();
    ctx.drawImage(image, stage.x - offsetX, stage.y - offsetY, width, height);
    ctx.restore();
  } else if (image.naturalWidth / image.naturalHeight < stage.w / stage.h) {
    const visibleSourceHeight = image.naturalWidth * stage.h / stage.w;
    const sourceY = (image.naturalHeight - visibleSourceHeight) * ((item.cropY ?? 50) / 100);
    ctx.drawImage(image, 0, sourceY, image.naturalWidth, visibleSourceHeight, stage.x, stage.y, stage.w, stage.h);
  } else {
    const scale = Math.min(stage.w / image.naturalWidth, stage.h / image.naturalHeight);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    ctx.drawImage(image, stage.x + (stage.w - w) / 2, stage.y + (stage.h - h) / 2, w, h);
  }

  if (expanded) {
    const hasTopInformation = ['topLeft', 'topRight'].some(slot => {
      const data = slotData(settings[slot], item, index, total, settings, fmt, slot);
      return data.type !== 'hidden' && !data.missing;
    });
    if (hasTopInformation) {
      const height = stage.h * .205;
      const gradient = ctx.createLinearGradient(0, stage.y, 0, stage.y + height);
      gradient.addColorStop(0, 'rgba(4,9,4,.55)');
      gradient.addColorStop(.34, 'rgba(4,9,4,.47)');
      gradient.addColorStop(1, 'rgba(4,9,4,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(stage.x, stage.y, stage.w, height);
    }
    if (!locationHidden) {
      const height = stage.h * .28;
      const gradient = ctx.createLinearGradient(0, stage.y + stage.h, 0, stage.y + stage.h - height);
      gradient.addColorStop(0, 'rgba(4,9,4,.58)');
      gradient.addColorStop(.30, 'rgba(4,9,4,.49)');
      gradient.addColorStop(1, 'rgba(4,9,4,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(stage.x, stage.y + stage.h - height, stage.w, height);
    }
  }

  const logo = await loadImage(logoSource);
  const topLeftData = slotData(settings.topLeft, item, index, total, settings, fmt, 'topLeft');
  const topRightData = slotData(settings.topRight, item, index, total, settings, fmt, 'topRight');
  const topLeftVisible = topLeftData.type !== 'hidden' && !topLeftData.missing;
  const topRightVisible = topRightData.type !== 'hidden' && !topRightData.missing;
  const singleTopSlot = topLeftVisible !== topRightVisible;
  const topGap = type.rootRem * 1.2;
  const splitWidth = 1800 - topGap;
  const topWidths = {
    topLeft: singleTopSlot ? 1800 * .8 : splitWidth / 2.65,
    topRight: singleTopSlot ? 1800 * .8 : splitWidth * 1.65 / 2.65,
  };
  const drawFittedText = (text, x, y, maxWidth) => {
    if (!maxWidth || ctx.measureText(text).width <= maxWidth) {
      ctx.fillText(text, x, y);
      return;
    }
    let low = 0;
    let high = text.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (ctx.measureText(`${text.slice(0, middle)}…`).width <= maxWidth) low = middle;
      else high = middle - 1;
    }
    ctx.fillText(`${text.slice(0, low)}…`, x, y);
  };
  const drawSlot = (slot, contentType) => {
    const data = slotData(contentType, item, index, total, settings, fmt, slot);
    if (data.type === 'hidden' || data.missing) return;
    const top = slot.startsWith('top');
    const right = slot.endsWith('Right');
    const paddingTop = top && expanded ? type.technical.size * (7 / 6) : 0;
    const paddingSide = top && expanded ? type.technical.size * (4 / 3) : 0;
    const x = right ? 2160 - edge - paddingSide : edge + paddingSide;
    const maxWidth = top ? Math.max(1, topWidths[slot] - paddingSide) : null;
    ctx.textAlign = right ? 'right' : 'left';
    if (data.type === 'logo') {
      const maxWidth = canvas.width * (top ? .14815 : .235);
      const maxHeight = canvas.height * (top ? .04 : .05);
      const qrSize = qrImage ? maxHeight : 0;
      const gap = qrImage ? canvas.width * .008 : 0;
      const logoScale = Math.min((maxWidth - qrSize - gap) / logo.naturalWidth, maxHeight / logo.naturalHeight);
      const width = logo.naturalWidth * logoScale;
      const height = logo.naturalHeight * logoScale;
      const logoX = right ? x - width - qrSize - gap : x;
      const logoY = top ? canvas.height * .075 : 2680;
      ctx.drawImage(logo, logoX, logoY + (qrSize ? (maxHeight - height) / 2 : 0), width, height);
      if (qrImage) ctx.drawImage(qrImage, logoX + width + gap, logoY, qrSize, qrSize);
      return;
    }
    const labelY = top
      ? canvas.height * (expanded ? .066 : .095) + paddingTop + type.label.size
      : 2695;
    ctx.fillStyle = top && expanded ? 'rgb(255 255 255 / 0.68)' : '#aaa59b';
    ctx.font = `${type.label.weight} ${type.label.size}px "DM Sans", sans-serif`;
    ctx.letterSpacing = `${type.label.spacing}px`;
    if (data.label) drawFittedText(data.label, x, labelY, maxWidth);
    ctx.fillStyle = top
      ? (expanded ? 'rgb(255 255 255 / 0.94)' : '#5f5b53')
      : '#aaa59a';
    const metric = top ? type.technical : type.counter;
    ctx.font = `${metric.weight} ${metric.size}px "DM Sans", sans-serif`;
    ctx.letterSpacing = `${metric.spacing}px`;
    const firstLineY = labelY + type.label.size * .45 + metric.size;
    data.lines.forEach((line, lineIndex) => drawFittedText(line, x, firstLineY + lineIndex * metric.lineHeight, maxWidth));
  };
  for (const slot of SLOT_KEYS) drawSlot(slot, settings[slot]);

  if (!locationHidden) {
    const { place: placeText, coordinates: coordinateText } = exportLocation;
    ctx.textAlign = 'right';
    ctx.fillStyle = expanded ? 'rgb(255 255 255 / 0.96)' : '#201f1b';
    let placeFontSize = type.place.size;
    ctx.letterSpacing = `${type.place.spacing}px`;
    ctx.font = `${type.place.weight} ${placeFontSize}px "Noto Serif SC", "Songti SC", serif`;
    const captionPaddingRight = expanded ? type.rootRem * .8 : 0;
    const maxPlaceWidth = canvas.width - edge * 2 - captionPaddingRight * 2;
    const minimumPlaceSize = type.place.size * .62;
    while (placeFontSize > minimumPlaceSize && ctx.measureText(placeText).width > maxPlaceWidth) {
      placeFontSize -= 1;
      ctx.font = `${type.place.weight} ${placeFontSize}px "Noto Serif SC", "Songti SC", serif`;
    }
    const captionTop = canvas.height * .791;
    const captionPaddingTop = expanded ? type.rootRem * .7 : 0;
    const captionRight = 2160 - edge - captionPaddingRight;
    const placeBaselineY = expanded
      ? captionTop + captionPaddingTop + Math.max(0, (type.place.lineHeight - placeFontSize) / 2) + placeFontSize * .82
      : 2320;
    if (exportPlaceVisible) ctx.fillText(placeText, captionRight, placeBaselineY, maxPlaceWidth);
    ctx.fillStyle = expanded ? 'rgb(255 255 255 / 0.72)' : '#858178';
    ctx.font = `${type.coordinates.weight} ${type.coordinates.size}px "Noto Serif SC", "Songti SC", serif`;
    ctx.letterSpacing = `${type.coordinates.spacing}px`;
    const coordinateBaselineY = exportPlaceVisible
      ? (expanded
        ? captionTop + captionPaddingTop + type.place.lineHeight + type.coordinates.marginTop + Math.max(0, (type.coordinates.lineHeight - type.coordinates.size) / 2) + type.coordinates.size * .82
        : placeBaselineY + Math.max(0, type.place.lineHeight - type.place.size * .82) + type.coordinates.marginTop + type.coordinates.size * .82)
      : (expanded
        ? captionTop + captionPaddingTop + Math.max(0, (type.coordinates.lineHeight - type.coordinates.size) / 2) + type.coordinates.size * .82
        : placeBaselineY);
    if (exportCoordinatesVisible) ctx.fillText(coordinateText, captionRight, coordinateBaselineY);
  }

  return canvasBlob(canvas);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(bytes) { let crc = 0xffffffff; for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }
function zipFiles(files) {
  const encoder = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const u16 = n => [n & 255, (n >>> 8) & 255];
  const u32 = n => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const local = new Uint8Array([80,75,3,4,20,0,0,0,0,0,0,0,0,0,...u32(crc),...u32(file.data.length),...u32(file.data.length),...u16(name.length),0,0,...name]);
    parts.push(local, file.data);
    const header = new Uint8Array([80,75,1,2,20,0,20,0,0,0,0,0,0,0,0,0,...u32(crc),...u32(file.data.length),...u32(file.data.length),...u16(name.length),0,0,0,0,0,0,0,0,0,0,0,0,...u32(offset),...name]);
    central.push(header);
    offset += local.length + file.data.length;
  }
  const centralSize = central.reduce((n, p) => n + p.length, 0);
  const end = new Uint8Array([80,75,5,6,0,0,0,0,...u16(files.length),...u16(files.length),...u32(centralSize),...u32(offset),0,0]);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

function safeName(name) { return name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_'); }
let exportBusy = false;

function setExportMenu(open) {
  el['export-menu'].classList.toggle('open', open);
  el['export-menu'].setAttribute('aria-hidden', String(!open));
  el['export-run'].setAttribute('aria-expanded', String(open));
}

el['export-run'].addEventListener('click', () => {
  if (exportBusy) return;
  const open = !el['export-menu'].classList.contains('open');
  setExportMenu(open);
  if (open) el['export-menu'].querySelector('button')?.focus();
});
el['export-menu'].addEventListener('click', async event => {
  const option = event.target.closest('.export-option');
  if (!option) return;
  setExportMenu(false);
  if (exportBusy || !photos.length) return;
  exportBusy = true;
  el['export-run'].disabled = true;
  el['export-run'].classList.add('busy');
  try {
    await exportSelection(option.dataset.export === 'all');
    notifyWorkspace('已生成下载文件');
  } catch (error) {
    console.error(error);
    notifyWorkspace('导出失败，请重试。若照片较多，可以先导出单张。', { error: true });
    el['export-run'].classList.add('failed');
    setTimeout(() => el['export-run'].classList.remove('failed'), 1400);
  } finally {
    exportBusy = false;
    el['export-run'].disabled = !photos.length;
    el['export-run'].classList.remove('busy');
  }
});
document.addEventListener('click', event => {
  if (!event.target.closest('.export-split')) setExportMenu(false);
});
document.addEventListener('keydown', event => {
  if (!el['export-menu'].classList.contains('open')) return;
  if (event.key === 'Escape') {
    setExportMenu(false);
    el['export-run'].focus();
  } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    const options = [...el['export-menu'].querySelectorAll('button')];
    const index = options.indexOf(document.activeElement);
    options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
  }
});

async function exportSelection(all) {
  const album = activeCollection();
  const settings = cloneDisplaySettings(displaySettings);
  const customLogo = settings.customLogoEnabled && customLogos.find(logo => logo.id === settings.customLogoId);
  const exportLogo = customLogo ? URL.createObjectURL(customLogo.blob) : '';
  const options = { settings, total: photos.length, sharePath: album.sharePath, logoSource: exportLogo || logoUrl, type: exportTypography(2160) };
  const selection = (all ? photos.map((item, index) => ({ item, index })) : [{ item: photos[current], index: current }])
    .map(({ item, index }) => ({ item: structuredClone(item), index }));
  const files = [];
  try {
    for (const [position, { item, index }] of selection.entries()) {
      notifyWorkspace(all ? `正在导出 · ${position + 1} / ${selection.length}` : '正在导出当前照片…', { pending: true });
      const preview = await createPreview(item.file);
      const url = URL.createObjectURL(preview);
      let blob;
      try { blob = await renderExport({ ...item, url }, index, options); }
      finally { URL.revokeObjectURL(url); }
      const name = `${safeName(item.file.name)}-stillfolio.png`;
      if (!all) return downloadBlob(blob, name);
      files.push({ name: `${String(position + 1).padStart(2, '0')}-${name}`, data: new Uint8Array(await blob.arrayBuffer()) });
    }
    downloadBlob(zipFiles(files), `${safeName(album.name)}-stillfolio.zip`);
  } finally {
    if (exportLogo) URL.revokeObjectURL(exportLogo);
    if (workspaceStatus.textContent.startsWith('正在导出')) notifyWorkspace('');
  }
}

function releasePhotoPreview(item) {
  if (!item) return;
  URL.revokeObjectURL(item.url);
  if (item.thumbnailUrl) URL.revokeObjectURL(item.thumbnailUrl);
}

async function restoreArchive(selectedId) {
  photos.forEach(releasePhotoPreview);
  photos = [];
  const revision = ++archiveLoadRevision;
  const collectionId = activeCollectionId;
  applyService(geoService, { persist: false, resolvePlace: false });
  showEmpty();
  el.place.textContent = '正在读取本机相册…';
  el.coordinates.textContent = '';
  try {
    const records = await loadPhotos(collectionId);
    if (revision !== archiveLoadRevision || collectionId !== activeCollectionId) return;
    const activeRecords = applyPhotoOrder(records.filter(record => !record.cloudDeleted), activeCollection().photoOrder);
    const restored = [];
    let unreadable = 0;
    for (const record of activeRecords) {
      let preview;
      try {
        preview = await createPreview(record.file);
      } catch (error) {
        console.error(`无法恢复 ${record.file?.name || record.id}`, error);
        unreadable++;
        continue;
      }
      record.url = URL.createObjectURL(preview);
      if (revision !== archiveLoadRevision || collectionId !== activeCollectionId) {
        URL.revokeObjectURL(record.url);
        restored.forEach(releasePhotoPreview);
        return;
      }
      record.exif ||= {};
      record.places ||= {};
      record.placeEditedByService ||= {};
      if (record.thumbnail) record.thumbnailUrl = URL.createObjectURL(record.thumbnail);
      normalizeCrop(record);
      restored.push(record);
    }
    if (revision !== archiveLoadRevision) {
      restored.forEach(releasePhotoPreview);
      return;
    }
    photos = restored;
    if (photos.length) show(Math.max(0, photos.findIndex(item => item.id === selectedId)));
    else showEmpty();
    if (unreadable) notifyWorkspace(`${unreadable} 张照片暂时无法打开，原文件已保留。`, { error: true });
  } catch (error) {
    if (revision !== archiveLoadRevision) return;
    console.error('无法恢复本地照片缓存', error);
    el.place.textContent = '无法读取本机作品集';
    el.coordinates.textContent = error.message || '请刷新页面后重试';
  }
}

async function restoreCustomAssets() {
  try {
    const [logos, avatar] = await Promise.all([loadAssets('custom-logo'), loadAsset('custom-avatar')]);
    customLogos = logos.map(asset => ({ ...asset, url: URL.createObjectURL(asset.blob) }));
    if (avatar) customAvatarUrl = URL.createObjectURL(avatar);
    renderAvatars();
    renderLogoLibrary();
  } catch (error) {
    console.warn('无法恢复自定义素材', error);
  }
}

const photoSorter = createPhotoSorter({
  trigger: document.querySelector('.collection-sort'),
  getPhotos: () => photos,
  getCollection: activeCollection,
  commit: (order, colors, collectionId) => {
    const collection = activeCollection();
    if (collection?.id !== collectionId) throw new Error('作品集已切换，请重新打开排序');
    const selectedId = photos[current]?.id;
    const previousOrder = collection.photoOrder, previousColors = collection.photoColors;
    collection.photoOrder = order;
    collection.photoColors = colors;
    try { saveCollections(collections, activeCollectionId); }
    catch (error) { collection.photoOrder = previousOrder; collection.photoColors = previousColors; throw error; }
    photos = applyPhotoOrder(photos, order);
    current = Math.max(0, photos.findIndex(photo => photo.id === selectedId));
    carousel.reset();
    show(current);
    renderCollections();
  },
});

document.querySelectorAll('.sermo-login').forEach(button => button.addEventListener('click', async () => {
  const note = button.closest('.user-subpanel')?.querySelector('.sermo-entry-note');
  button.disabled = true;
  const label = button.textContent;
  button.textContent = '正在前往友间…';
  if (note) note.hidden = true;
  try {
    if (cloudSignInIntent) sessionStorage.setItem(cloudIntentKey, JSON.stringify({ ...cloudSignInIntent, startedAt: Date.now() }));
    else sessionStorage.removeItem(cloudIntentKey);
    await startSermoLogin({ returnEditor: !shell.classList.contains('mobile-library-open') });
  } catch (error) {
    sessionStorage.removeItem(cloudIntentKey);
    if (note) { note.textContent = error.message || '无法连接授权服务，请稍后重试'; note.hidden = false; }
    button.disabled = false; button.textContent = label;
  }
}));
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  sessionStorage.removeItem(cloudIntentKey);
  document.querySelectorAll('.sermo-login').forEach(button => { button.disabled = false; button.textContent = '使用友间登录'; });
});
renderCollections();
restoreCustomAssets().then(restoreArchive);
restoreAccount().then(user => {
  const returnEditor = sessionStorage.getItem('stillfolio-sermo-return-editor') === 'true';
  sessionStorage.removeItem('stillfolio-sermo-return-editor');
  if (user && returnEditor && mobileViewport.matches) openMobileEditor();
  let intent;
  try { intent = JSON.parse(sessionStorage.getItem(cloudIntentKey)); } catch {}
  sessionStorage.removeItem(cloudIntentKey);
  if (!user || !intent || Date.now() - intent.startedAt > 300000) return;
  if (intent.mode === 'library') openSyncPanel(activeCollectionId, 'global');
  if (intent.mode === 'publish' && intent.collectionId === activeCollectionId) requestCollectionSync(intent.collectionId);
});

window.addEventListener('online', async () => {
  await restoreAccount();
  if (el['canvas-sync-panel'].classList.contains('open') && syncPanelMode === 'global') refreshRemoteAlbums();
});
