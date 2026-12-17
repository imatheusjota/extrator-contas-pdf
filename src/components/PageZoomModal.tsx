import React, { useEffect, useState } from 'react';
import { X, FileText, Layers, Building2, Calendar } from 'lucide-react';
import { ParsedPageInfo } from '../types';
import { renderPdfPageThumbnail } from '../utils/pdfEngine';

interface PageZoomModalProps {
  docId: string;
  fileName: string;
  pageInfo: ParsedPageInfo;
  initialImageUrl: string;
  onClose: () => void;
}

export const PageZoomModal: React.FC<PageZoomModalProps> = ({
  docId,
  fileName,
  pageInfo,
  initialImageUrl,
  onClose,
}) => {
  const [hiResUrl, setHiResUrl] = useState<string>(initialImageUrl);
  const [showRawText, setShowRawText] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    renderPdfPageThumbnail(docId, pageInfo.pageNumber, 1.65)
      .then((url) => {
        if (!cancelled) setHiResUrl(url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [docId, pageInfo.pageNumber]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-container"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <header className="modal-header">
          <div className="modal-title-group">
            <span className="modal-kicker">{fileName}</span>
            <h3>
              Página {pageInfo.pageNumber} — Conta {pageInfo.accountNormalized} (
              {pageInfo.reportPaginationLabel})
            </h3>
          </div>
          <div className="modal-actions">
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => setShowRawText((v) => !v)}
            >
              <FileText size={15} />
              {showRawText ? 'Ver Imagem da Página' : 'Ver Texto Extraído'}
            </button>
            <button
              type="button"
              className="modal-close-btn"
              onClick={onClose}
              aria-label="Fechar"
            >
              <X size={20} />
            </button>
          </div>
        </header>

        <div className="modal-meta-bar">
          <span>
            <Building2 size={14} /> {pageInfo.bankName}{' '}
            {pageInfo.agency ? `• Ag. ${pageInfo.agency}` : ''}
          </span>
          <span>
            <Layers size={14} /> Paginação no Relatório:{' '}
            <strong>{pageInfo.reportPaginationLabel}</strong>
          </span>
          <span>
            <Calendar size={14} /> Competência: {pageInfo.period}
          </span>
        </div>

        <div className="modal-body">
          {showRawText ? (
            <pre className="modal-raw-text">{pageInfo.rawText}</pre>
          ) : (
            <div className="modal-image-scroll">
              <img
                src={hiResUrl}
                alt={`Página ${pageInfo.pageNumber}`}
                className="modal-hi-res-img"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
