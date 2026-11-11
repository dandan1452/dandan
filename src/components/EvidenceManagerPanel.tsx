import React, { useRef, useState } from 'react';
import {
  Upload,
  ArrowUp,
  ArrowDown,
  Trash2,
  Hash,
  ArrowUpDown,
  AlertCircle,
  AlertTriangle,
  Eye,
  Play,
  Film,
  Image as ImageIcon,
  X,
  FileCheck2,
  ChevronRight,
  ChevronDown,
} from 'lucide-react';
import {
  EVIDENCE_TAG_PRESETS,
  EvidenceItem,
  ValidationResult,
} from '../types/evidence';
import {
  formatDisplaySha256,
  formatExactBytes,
  formatReadableBytesWithExact,
  formatVideoDuration,
  MAGIC_BYTES_BOUNDARY_DECLARATION_TEXT,
  mapEvidenceTagToLegacyCategory,
  parseTimestampMs,
} from '../utils/validator';

interface EvidenceManagerPanelProps {
  items: EvidenceItem[];
  validation: ValidationResult;
  archiveNameMap: Map<string, string>;
  uploadErrors: string[];
  onDismissUploadErrors: () => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onUpdateItem: (id: string, patch: Partial<EvidenceItem>) => void;
  onMoveItem: (index: number, direction: 'up' | 'down') => void;
  onDeleteItem: (id: string) => void;
  onRenumberAll: () => void;
  onSortByTimestamp: () => void;
}

export const EvidenceManagerPanel: React.FC<EvidenceManagerPanelProps> = ({
  items,
  validation,
  archiveNameMap,
  uploadErrors,
  onDismissUploadErrors,
  onUploadFiles,
  onUpdateItem,
  onMoveItem,
  onDeleteItem,
  onRenumberAll,
  onSortByTimestamp,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [previewModalItem, setPreviewModalItem] = useState<EvidenceItem | null>(
    null
  );
  const [expandedMetaIds, setExpandedMetaIds] = useState<
    Record<string, boolean>
  >({});

  const imageCount = items.filter((i) => i.mediaType !== 'video').length;
  const videoCount = items.filter((i) => i.mediaType === 'video').length;

  const toggleMetaExpand = (id: string) => {
    setExpandedMetaIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadFiles(e.dataTransfer.files);
    }
  };

  const getItemIssues = (itemId: string) => {
    const itemErrors = validation.errors.filter((e) =>
      e.relatedEvidenceIds?.includes(itemId)
    );
    const itemWarnings = validation.warnings.filter((w) =>
      w.relatedEvidenceIds?.includes(itemId)
    );
    return { itemErrors, itemWarnings };
  };

  return (
    <section
      id="section-evidence"
      aria-labelledby="heading-evidence-manager"
      className="scroll-mt-20 bg-white border border-slate-200/90 rounded-xl p-6 shadow-xs"
    >
      {/* Header & Batch Ordering Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 mb-5 border-b border-slate-100">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="heading-evidence-manager"
              className="text-base font-semibold text-slate-900"
            >
              02. 举证凭证（图片 / 视频）管理与排序（共 {items.length} 份）
            </h2>
            {items.length > 0 && (
              <span className="px-2 py-0.5 text-xs font-mono bg-slate-100 text-slate-700 border border-slate-200 rounded-md">
                图片 {imageCount} 张 · 视频 {videoCount} 个
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            原图与视频原件字节级无损保存并计算 SHA-256 指纹，支持拖拽上传或按 Ctrl+V 直接粘贴截图。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRenumberAll}
            disabled={items.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Hash className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>一键重新编号 (001..N)</span>
          </button>

          <button
            type="button"
            onClick={onSortByTimestamp}
            disabled={items.length < 2}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowUpDown className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>按时间升序排列</span>
          </button>
        </div>
      </div>

      {/* Dismissible Upload Validation Error Banner */}
      {uploadErrors.length > 0 && (
        <div
          role="alert"
          className="mb-4 bg-red-50 border border-red-200 rounded-xl p-3.5 text-xs text-red-900 flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-red-900">
                文件上传校验拦截（共 {uploadErrors.length} 项未通过）：
              </div>
              <ul className="list-disc pl-4 space-y-0.5 text-red-800">
                {uploadErrors.map((msg, i) => (
                  <li key={i}>{msg}</li>
                ))}
              </ul>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissUploadErrors}
            aria-label="关闭上传错误提示"
            className="p-1 text-red-700 hover:text-red-950 hover:bg-red-100 rounded cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Modernized Multimedia Dropzone */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={() => fileInputRef.current?.click()}
        className={`mb-5 border-2 border-dashed rounded-xl p-5 transition-colors cursor-pointer ${
          isDragging
            ? 'border-[#2563EB] bg-blue-50/50'
            : 'border-slate-300 hover:border-[#2563EB] bg-slate-50/70'
        }`}
      >
        <input
          ref={fileInputRef}
          id="file-upload-input"
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,.webp,.gif,.bmp,.mp4,.mov,.webm,image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onUploadFiles(e.target.files);
              e.target.value = '';
            }
          }}
          onClick={(e) => e.stopPropagation()}
          className="sr-only"
        />
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 text-left">
            <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-200 text-[#2563EB] flex items-center justify-center shrink-0">
              <Upload className="w-5 h-5" />
            </div>
            <div>
              <p className="text-sm font-medium text-slate-900">
                点击选择图片或视频、拖拽原件至此，或直接按 Ctrl+V 粘贴截图
              </p>
              <p className="text-xs text-slate-500 mt-0.5">
                支持图片 JPG / PNG / WebP（单张 ≤ 20MB）与视频 MP4 / MOV / WebM（单个 ≤ 200MB）· 流式直写累计 ≤ 500MB（普通浏览器内存降级模式建议 ≤ 200MB）· 100% 原始字节无损归档
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                {MAGIC_BYTES_BOUNDARY_DECLARATION_TEXT}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              fileInputRef.current?.click();
            }}
            className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-2xs"
          >
            选择本地图片 / 视频
          </button>
        </div>
      </div>

      {/* Evidence List */}
      {items.length === 0 ? (
        <div className="border border-slate-200/80 rounded-xl p-8 text-center bg-slate-50/50">
          <p className="text-sm font-medium text-slate-700">
            暂无举证凭证文件（支持图片与视频混合整理）
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-lg mx-auto">
            点击上方区域选择本地凭证图片或开箱/打包视频、直接按 Ctrl+V 粘贴剪贴板截图，或在顶部导航栏打开「示例与工具」加载内置测试案例。
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {items.map((item, index) => {
            const { itemErrors, itemWarnings } = getItemIssues(item.id);
            const hasError =
              itemErrors.length > 0 || Boolean(item.integrityError);
            const hasWarning = itemWarnings.length > 0;
            const archiveFileName =
              archiveNameMap.get(item.id) || item.originalFileName;
            const fullShaDisplay = formatDisplaySha256(
              item.sha256Full,
              item.isHashFallback
            );
            const isTimeEmptyOrInvalid =
              !item.timestamp.trim() ||
              parseTimestampMs(item.timestamp) === null;
            const isMetaExpanded = Boolean(expandedMetaIds[item.id]);
            const isVideo = item.mediaType === 'video';
            const formatBadgeText =
              item.fileFormat || (isVideo ? 'MP4' : 'PNG');
            const durationText = isVideo
              ? formatVideoDuration(item.durationSeconds)
              : null;
            const isTagMissing =
              !item.evidenceTag || item.evidenceTag.trim() === '';
            const readableSize =
              item.byteSize >= 1024 * 1024
                ? `${(item.byteSize / (1024 * 1024)).toFixed(2)} MB`
                : `${(item.byteSize / 1024).toFixed(1)} KB`;

            return (
              <article
                key={item.id}
                id={`evidence-card-${item.id}`}
                aria-label={`凭证条目 ${index + 1} ${item.evidenceCode}`}
                className={`scroll-mt-20 border rounded-xl overflow-hidden transition-colors ${
                  hasError
                    ? 'border-red-300 bg-white'
                    : hasWarning
                    ? 'border-amber-300 bg-white'
                    : 'border-slate-200 bg-white'
                }`}
              >
                {/* 卡片头部（Card Header）：左 编号输入框 + 11项证据类型标签下拉框 + 标题输入框；右 状态角标 + 上移/下移/删除 */}
                <div className="px-4 py-3 bg-slate-50/70 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 flex-1 min-w-[260px]">
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-xs font-mono text-slate-400">
                        #{index + 1}
                      </span>
                      <input
                        id={`code-${item.id}`}
                        type="text"
                        aria-label={`第 ${index + 1} 项证据编号`}
                        value={item.evidenceCode}
                        onChange={(e) =>
                          onUpdateItem(item.id, {
                            evidenceCode: e.target.value,
                          })
                        }
                        placeholder="001"
                        className="w-16 px-2 py-1 text-xs font-mono font-bold text-[#1E3A8A] bg-blue-50/80 border border-blue-200 rounded-md focus:outline-none focus:border-[#2563EB] focus:bg-white"
                      />
                    </div>

                    {/* V0.3.0 11 项证据类型标签选择器（支持选择“其他”并保留“其他”或输入自定义标签文本） */}
                    {(() => {
                      const rawTag = item.evidenceTag ?? '';
                      const nonOtherPresets = EVIDENCE_TAG_PRESETS.filter(
                        (t) => t !== '其他'
                      ) as readonly string[];
                      const isCustomOrOther =
                        rawTag !== '' && !nonOtherPresets.includes(rawTag);
                      const selectTagValue =
                        rawTag === ''
                          ? ''
                          : isCustomOrOther
                          ? '其他'
                          : rawTag;

                      return (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <select
                            id={`tag-${item.id}`}
                            aria-label={`第 ${index + 1} 项证据类型标签`}
                            value={selectTagValue}
                            onChange={(e) => {
                              const selectedTag = e.target.value;
                              onUpdateItem(item.id, {
                                evidenceTag: selectedTag,
                                category:
                                  mapEvidenceTagToLegacyCategory(selectedTag),
                                migratedFromLegacy: false,
                              });
                            }}
                            className={`w-40 shrink-0 px-2.5 py-1 text-xs font-medium rounded-md border focus:outline-none focus:ring-2 ${
                              isTagMissing
                                ? 'border-amber-400 bg-amber-50/60 text-amber-900 focus:border-amber-500 focus:ring-amber-500/15'
                                : 'border-slate-300 bg-white text-slate-800 focus:border-[#2563EB] focus:ring-blue-500/15'
                            }`}
                          >
                            <option value="">-- 请选择证据类型标签 * --</option>
                            {EVIDENCE_TAG_PRESETS.map((tag) => (
                              <option key={tag} value={tag}>
                                {tag}
                              </option>
                            ))}
                          </select>

                          {isCustomOrOther && (
                            <input
                              id={`tag-custom-${item.id}`}
                              type="text"
                              aria-label={`第 ${index + 1} 项自定义证据类型标签`}
                              value={rawTag === '其他' ? '' : rawTag}
                              onChange={(e) => {
                                const customVal = e.target.value;
                                const nextTag =
                                  customVal.trim() === '' ? '其他' : customVal;
                                onUpdateItem(item.id, {
                                  evidenceTag: nextTag,
                                  category:
                                    mapEvidenceTagToLegacyCategory(nextTag),
                                  migratedFromLegacy: false,
                                });
                              }}
                              placeholder="保留“其他”或输入自定义类型"
                              className="w-40 px-2 py-1 text-xs text-slate-900 bg-white border border-blue-300 rounded-md focus:outline-none focus:border-[#2563EB] focus:ring-2 focus:ring-blue-500/15"
                            />
                          )}
                        </div>
                      );
                    })()}

                    <input
                      id={`title-${item.id}`}
                      type="text"
                      aria-label={`第 ${index + 1} 项证据名称`}
                      value={item.title}
                      onChange={(e) =>
                        onUpdateItem(item.id, { title: e.target.value })
                      }
                      placeholder="请输入凭证简称（如：仓库打包视频 / 称重底单）*"
                      className={`flex-1 min-w-[140px] px-2.5 py-1 text-sm text-slate-900 rounded-md border focus:outline-none focus:ring-2 ${
                        !item.title.trim()
                          ? 'border-amber-300 bg-amber-50/30 focus:border-amber-500 focus:ring-amber-500/15'
                          : 'border-slate-300 bg-white focus:border-[#2563EB] focus:ring-blue-500/15'
                      }`}
                    />
                  </div>

                  {/* 右侧：媒体类型角标 + 状态角标 + 紧凑图标操作按钮 */}
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-semibold rounded-md border ${
                        isVideo
                          ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                          : 'bg-slate-100 text-slate-700 border-slate-200'
                      }`}
                    >
                      {isVideo ? (
                        <Film className="w-3 h-3 text-indigo-600" />
                      ) : (
                        <ImageIcon className="w-3 h-3 text-slate-600" />
                      )}
                      <span>
                        {isVideo ? '视频' : '图片'} · {formatBadgeText}
                      </span>
                      {durationText && <span>· {durationText}</span>}
                    </span>

                    {hasError ? (
                      <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-md">
                        ⛔ 冲突
                      </span>
                    ) : hasWarning ? (
                      <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md">
                        ⚠ 待补全
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md">
                        ✓ 完整
                      </span>
                    )}

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onMoveItem(index, 'up')}
                        disabled={index === 0}
                        title="上移凭证"
                        aria-label={`上移第 ${index + 1} 项凭证`}
                        className="p-1.5 text-slate-600 bg-white hover:bg-slate-100 border border-slate-200 disabled:opacity-35 rounded-md transition-colors cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => onMoveItem(index, 'down')}
                        disabled={index === items.length - 1}
                        title="下移凭证"
                        aria-label={`下移第 ${index + 1} 项凭证`}
                        className="p-1.5 text-slate-600 bg-white hover:bg-slate-100 border border-slate-200 disabled:opacity-35 rounded-md transition-colors cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeleteItem(item.id)}
                        title="删除凭证"
                        aria-label={`删除第 ${index + 1} 项凭证 ${item.evidenceCode}`}
                        className="p-1.5 text-red-600 bg-white hover:bg-red-50 border border-slate-200 hover:border-red-200 rounded-md transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* 卡片主体（Card Body）：左 120px × 120px 固定圆角多媒体缩略图容器；右 发生时间 + 证据具体说明 */}
                <div className="p-4">
                  {(hasError || hasWarning) && (
                    <div className="mb-3 space-y-1.5">
                      {itemErrors.map((err) => (
                        <div
                          key={err.id}
                          className="flex items-start gap-2 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5"
                        >
                          <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                          <span>
                            <strong className="font-semibold">
                              {err.title}：
                            </strong>
                            {err.message}
                          </span>
                        </div>
                      ))}
                      {itemWarnings.map((warn) => (
                        <div
                          key={warn.id}
                          className="flex items-start gap-2 text-xs text-amber-800 bg-amber-50/70 border border-amber-200 rounded-lg px-3 py-1.5"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                          <span>
                            <strong className="font-semibold">
                              {warn.title}：
                            </strong>
                            {warn.message}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row gap-4 items-start">
                    {/* 左侧：固定 120px × 120px 多媒体预览容器（支持图片与视频及编码受限优雅降级） */}
                    <div className="w-[120px] h-[120px] shrink-0 relative group border border-slate-200 rounded-lg overflow-hidden flex items-center justify-center bg-slate-100">
                      {isVideo ? (
                        item.previewSupported === false || !item.previewUrl ? (
                          <div
                            onClick={() => setPreviewModalItem(item)}
                            className="w-full h-full bg-slate-900 text-slate-100 p-2 flex flex-col items-center justify-center text-center cursor-pointer"
                            title="视频原件已就绪（当前环境不支持直接播放预览，不影响无损导出）"
                          >
                            <Film className="w-5 h-5 text-blue-300 mb-1 shrink-0" />
                            <span className="text-[10px] leading-tight text-slate-200">
                              视频原件已就绪（不支持直接预览，不影响无损导出）
                            </span>
                          </div>
                        ) : (
                          <>
                            <video
                              src={item.previewUrl}
                              preload="metadata"
                              muted
                              playsInline
                              onClick={() => setPreviewModalItem(item)}
                              onError={() =>
                                onUpdateItem(item.id, {
                                  previewSupported: false,
                                })
                              }
                              className="w-full h-full object-cover cursor-pointer bg-slate-950"
                            />
                            <button
                              type="button"
                              onClick={() => setPreviewModalItem(item)}
                              aria-label={`播放预览视频凭证 ${item.evidenceCode}`}
                              className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-white bg-slate-900/85 hover:bg-slate-900 rounded transition-opacity cursor-pointer"
                            >
                              <Play className="w-3 h-3 fill-current" />
                              <span>播放</span>
                            </button>
                          </>
                        )
                      ) : item.previewUrl ? (
                        <>
                          <img
                            src={item.previewUrl}
                            alt={`凭证 ${item.evidenceCode} 预览：${item.title || item.originalFileName}`}
                            referrerPolicy="no-referrer"
                            onClick={() => setPreviewModalItem(item)}
                            className="w-full h-full object-contain cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => setPreviewModalItem(item)}
                            aria-label={`放大查看凭证 ${item.evidenceCode} 原图与哈希详情`}
                            className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-white bg-slate-900/80 hover:bg-slate-900 rounded transition-opacity cursor-pointer"
                          >
                            <Eye className="w-3 h-3" />
                            <span>放大</span>
                          </button>
                        </>
                      ) : (
                        <div className="text-[11px] text-slate-500 p-2 text-center leading-tight">
                          无损原件
                          <div className="font-mono mt-1 truncate max-w-[100px]">
                            {item.originalFileName}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 右侧：发生时间 + 证据具体说明 */}
                    <div className="flex-1 w-full grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <div className="sm:col-span-5">
                        <label
                          htmlFor={`timestamp-${item.id}`}
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          对应发生时间 <span className="text-amber-600">*</span>
                        </label>
                        <input
                          id={`timestamp-${item.id}`}
                          type="datetime-local"
                          value={item.timestamp}
                          onChange={(e) =>
                            onUpdateItem(item.id, { timestamp: e.target.value })
                          }
                          className={`w-full px-3 py-1.5 text-sm text-slate-900 font-mono tabular-nums rounded-lg border focus:outline-none focus:ring-2 ${
                            isTimeEmptyOrInvalid
                              ? 'border-amber-300 bg-amber-50/30 focus:border-amber-500 focus:ring-amber-500/15'
                              : 'border-slate-300 bg-white focus:border-[#2563EB] focus:ring-blue-500/15'
                          }`}
                        />
                      </div>

                      <div className="sm:col-span-7">
                        <label
                          htmlFor={`desc-${item.id}`}
                          className="block text-xs font-medium text-slate-700 mb-1"
                        >
                          证据文字说明（证明目的）{' '}
                          <span className="text-xs font-normal text-slate-400">
                            （选填，将写入 02_证据目录.txt）
                          </span>
                        </label>
                        <textarea
                          id={`desc-${item.id}`}
                          rows={2}
                          value={item.description}
                          onChange={(e) =>
                            onUpdateItem(item.id, {
                              description: e.target.value,
                            })
                          }
                          placeholder="例如：2026-05-01 14:15 仓库监控记录打包过程，画面清晰显示装入3件完好商品并封箱..."
                          className={`w-full px-3 py-1.5 text-sm text-slate-900 rounded-lg border focus:outline-none focus:ring-2 ${
                            !item.description.trim()
                              ? 'border-amber-300 bg-amber-50/30 focus:border-amber-500 focus:ring-amber-500/15'
                              : 'border-slate-300 bg-white focus:border-[#2563EB] focus:ring-blue-500/15'
                          }`}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* 卡片底部（可折叠技术元数据栏——渐进式披露） */}
                <div className="px-4 py-2 bg-slate-50/80 border-t border-slate-100 text-xs text-slate-500">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-slate-600 truncate max-w-full sm:max-w-[65%]">
                      原始文件: {item.originalFileName} ({readableSize}
                      {durationText ? ` · 时长 ${durationText}` : ''}) → 03_证据材料/{archiveFileName}
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleMetaExpand(item.id)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] cursor-pointer shrink-0"
                    >
                      <span>
                        {isMetaExpanded
                          ? '收起 SHA-256 指纹与归档路径'
                          : '查看 SHA-256 指纹与归档路径'}
                      </span>
                      {isMetaExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  {isMetaExpanded && (
                    <div className="mt-2 pt-2 border-t border-slate-200/70 font-mono text-[11px] text-slate-600 space-y-1 break-all">
                      <div>
                        <strong className="text-slate-700">
                          完整 SHA-256 指纹：
                        </strong>
                        {fullShaDisplay}
                      </div>
                      <div>
                        <strong className="text-slate-700">精确字节数：</strong>
                        {formatReadableBytesWithExact(item.byteSize)}
                      </div>
                      <div>
                        <strong className="text-slate-700">
                          包内相对归档路径：
                        </strong>
                        03_证据材料/{archiveFileName}
                      </div>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Modal for Full Original Image or Video Inspection */}
      {previewModalItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-preview-title"
          className="fixed inset-0 z-50 bg-slate-900/75 flex items-center justify-center p-4"
          onClick={() => setPreviewModalItem(null)}
        >
          <div
            className="bg-white rounded-xl max-w-3xl w-full p-5 shadow-xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 pb-3 mb-4 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <FileCheck2 className="w-5 h-5 text-[#2563EB]" />
                <h3
                  id="modal-preview-title"
                  className="text-base font-semibold text-slate-900"
                >
                  原始无损凭证预览：[{previewModalItem.evidenceCode}]{' '}
                  {previewModalItem.evidenceTag
                    ? `（${previewModalItem.evidenceTag}）`
                    : ''}{' '}
                  {previewModalItem.title || previewModalItem.originalFileName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewModalItem(null)}
                aria-label="关闭原件预览弹窗"
                className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-slate-100 border border-slate-200 rounded-lg p-3 flex items-center justify-center max-h-[60vh] overflow-auto">
              {previewModalItem.mediaType === 'video' ? (
                previewModalItem.previewSupported === false ||
                !previewModalItem.previewUrl ? (
                  <div className="p-8 text-center text-slate-700 space-y-2">
                    <Film className="w-8 h-8 text-[#2563EB] mx-auto" />
                    <p className="text-sm font-semibold">
                      视频原件已就绪（当前环境不支持直接播放预览，不影响无损导出）
                    </p>
                    <p className="text-xs text-slate-500">
                      部分 H.265 / HEVC 编码视频受限于当前系统解码器无法直接播放，但原始文件字节与 SHA-256 已完整保留，将 100% 无损写入 ZIP 包的 03_证据材料/ 目录。
                    </p>
                  </div>
                ) : (
                  <video
                    src={previewModalItem.previewUrl}
                    controls
                    autoPlay
                    preload="metadata"
                    onError={() => {
                      onUpdateItem(previewModalItem.id, {
                        previewSupported: false,
                      });
                      setPreviewModalItem((prev) =>
                        prev ? { ...prev, previewSupported: false } : null
                      );
                    }}
                    className="max-w-full max-h-[55vh] rounded bg-black"
                  />
                )
              ) : (
                <img
                  src={previewModalItem.previewUrl}
                  alt={
                    previewModalItem.title || previewModalItem.originalFileName
                  }
                  referrerPolicy="no-referrer"
                  className="max-w-full max-h-[55vh] object-contain"
                />
              )}
            </div>

            <div className="mt-4 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs font-mono text-slate-700 space-y-1">
              <div>原始文件名：{previewModalItem.originalFileName}</div>
              <div>
                精确字节数：{formatExactBytes(previewModalItem.byteSize)}
                （直接引用原始 File 对象，零重编码）
              </div>
              <div className="break-all">
                完整 SHA-256：
                {formatDisplaySha256(
                  previewModalItem.sha256Full,
                  previewModalItem.isHashFallback
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
