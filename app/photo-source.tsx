import { photoSourceLimit } from "../db/article-model.mjs";

export function PhotoCredit({ source }: { source: string }) {
  const name = source.trim();
  return name ? <figcaption className="photo-credit">Fotoğraf: {name}</figcaption> : null;
}

type FieldProps = {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error?: string;
};

export function PhotoSourceField({ value, onChange, disabled, error }: FieldProps) {
  return <label className="wide photo-source-field">
    Fotoğraf kaynağı <small>İsteğe bağlı</small>
    <input value={value} onChange={event => onChange(event.target.value)} disabled={disabled}
      name="photoSource" maxLength={photoSourceLimit} placeholder="Örn. Anadolu Ajansı (AA)"
      aria-invalid={Boolean(error)} aria-describedby={error ? "photo-source-error" : "photo-source-hint"} />
    {error
      ? <em id="photo-source-error" role="alert">{error}</em>
      : <span id="photo-source-hint">Kapak fotoğrafının altında görünür.</span>}
  </label>;
}

// Başka bir kapağa geçildiğinde önceki fotoğrafın kaynağını taşımayın.
export function coverChange(article: { heroImage: string; photoSource: string }, heroImage: string) {
  const replaced = article.heroImage && article.heroImage !== heroImage;
  return { heroImage, photoSource: replaced ? "" : article.photoSource };
}
