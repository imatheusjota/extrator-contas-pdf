import React, { useEffect, useRef, useState } from 'react';
import { Check, Eye, FileText, Layers } from 'lucide-react';
import { ParsedPageInfo } from '../types';
import { renderPdfPageThumbnail } from '../utils/pdfEngine';

interface PageThumbnailCardProps {
  docId: string;
  pageInfo: ParsedPageInfo;
  isSelected: boolean;
  onToggleSelect: (pageNumber: number) => void;
  onOpenZoom: (pageInfo: ParsedPageInfo, imageUrl: string) => void;
}

export const PageThumbnailCard: React.FC<PageThumbnailCardProps> = ({
  docId,
  pageInfo,
  isSelected,
  onToggleSelect,
  onOpenZoom,
}) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isVisible, setIsVisible] = useState<boolean>(false);
  const cardRef = useRef<HTMLDivElement | null>(null);

  // Lazy-render thumbnails only when they enter or approach the viewport
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '240px' }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    setLoading(true);
    renderPdfPageThumbnail(docId, pageInfo.pageNumber, 0.65)
      .then((url) => {
        if (!cancelled) {
          setThumbUrl(url);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isVisible, docId, pageInfo.pageNumber]);

  const badgeTypeClass =
    pageInfo.pageType === 'CONCILIACAO'
      ? 'badge-conciliacao'
      : pageInfo.pageType === 'EXTRATO_INICIO'
      ? 'badge-inicio'
      : 'badge-continuacao';

  const badgeLabel =
    pageInfo.pageType === 'CONCILIACAO'
      ? 'Conciliação'
      : pageInfo.pageType === 'EXTRATO_INICIO'
      ? `Início • ${pageInfo.reportPaginationLabel}`
      : `Continuação • ${pageInfo.reportPaginationLabel}`;

  return (
    <div
      ref={cardRef}
      className={`thumb-card ${isSelected ? 'thumb-selected' : 'thumb-excluded'}`}
    >
      <div className="thumb-header">
        <button
          type="button"
          className={`thumb-checkbox ${isSelected ? 'checked' : ''}`}
          onClick={() => onToggleSelect(pageInfo.pageNumber)}
          title={
            isSelected
              ? 'Clique para remover esta página do recorte'
              : 'Clique para incluir esta página no recorte'
          }
        >
          {isSelected && <Check size={13} strokeWidth={3} />}
          <span>Pág. {pageInfo.pageNumber}</span>
        </button>

        <span className={`thumb-type-badge ${badgeTypeClass}`}>
          <Layers size={11} />
          {badgeLabel}
        </span>
      </div>

      <div
        className="thumb-canvas-wrap"
        onClick={() => thumbUrl && onOpenZoom(pageInfo, thumbUrl)}
      >
        {loading ? (
          <div className="thumb-skeleton">
            <FileText size={24} className="pulse-icon" />
            <span>Pág. {pageInfo.pageNumber}...</span>
          </div>
        ) : thumbUrl ? (
          <>
            <img
              src={thumbUrl}
              alt={`Página ${pageInfo.pageNumber} - ${badgeLabel}`}
              className="thumb-img"
              loading="lazy"
            />
            <div className="thumb-hover-overlay">
              <span className="thumb-zoom-btn">
                <Eye size={15} />
                Ampliar Página
              </span>
            </div>
          </>
        ) : (
          <div className="thumb-skeleton">
            <span>Prévia indisponível</span>
          </div>
        )}
      </div>

      <div className="thumb-footer">
        <div className="thumb-footer-row">
          <span className="thumb-acc-code">Conta {pageInfo.accountNormalized}</span>
          {pageInfo.isTrailingEmptyContinuation && (
            <span
              className="thumb-trailing-tag"
              title="Página final apenas com rodapé de continuação"
            >
              Só rodapé
            </span>
          )}
        </div>
        <p className="thumb-desc" title={pageInfo.accountDescription}>
          {pageInfo.accountDescription || pageInfo.bankName}
        </p>
      </div>
    </div>
  );
};
