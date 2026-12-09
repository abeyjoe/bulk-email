import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { Send, Eye, Code, Tag } from 'lucide-react';

function formatMessage(message: string) {
  if (/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*|\/)?>/i.test(message)) return { htmlContent: message };
  const escaped = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return { htmlContent: `<p>${escaped.replace(/\r?\n/g, '<br>')}</p>`, plainTextContent: message };
}

export const CreateCampaign: React.FC = () => {
  const navigate = useNavigate();
  const [lists, setLists] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [audienceFile, setAudienceFile] = useState<File | null>(null);
  const [emailColumn, setEmailColumn] = useState('email');
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [importSummary, setImportSummary] = useState<{
    listId?: string;
    addedToListCount: number;
    invalidEmailCount: number;
    duplicateCount: number;
    validRecords: number;
    errors: { row: number; reason: string }[];
  } | null>(null);

  const [campaign, setCampaign] = useState({
    subject: '',
    senderName: '',
    senderEmail: '',
    targetListId: '',
    templateId: '',
    htmlContent: '',
    plainTextContent: '',
  });

  const [activeTab, setActiveTab] = useState<'editor' | 'preview'>('editor');

  useEffect(() => {
    apiRequest('/recipients/lists').then((r) => setLists(r.lists || []));
    apiRequest('/templates').then((r) => setTemplates(r.templates || []));
  }, []);

  const handleTemplateSelect = (templateId: string) => {
    const tmpl = templates.find((t) => t.id === templateId);
    if (!templateId) {
      setCampaign(previous => ({ ...previous, templateId: '', plainTextContent: '' }));
    } else if (tmpl) {
      setCampaign((prev) => ({
        ...prev,
        templateId,
        subject: tmpl.subject,
        htmlContent: tmpl.htmlContent,
        plainTextContent: tmpl.plainTextContent || '',
      }));
    }
  };

  const insertVariable = (varName: string) => {
    setCampaign((prev) => ({
      ...prev,
      htmlContent: prev.htmlContent + ` {{${varName}}}`,
    }));
  };

  const scanAudience = async () => {
    if (!audienceFile || !consentConfirmed || !emailColumn.trim()) return;
    setScanning(true);
    setImportSummary(null);
    try {
      const fileBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read the audience file'));
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.readAsDataURL(audienceFile);
      });
      const listName = `${campaign.subject.trim() || 'Campaign'} · ${audienceFile.name}`;
      const { summary } = await apiRequest('/recipients/import', {
        method: 'POST',
        body: JSON.stringify({
          fileBase64,
          fileName: audienceFile.name,
          listName,
          columnMapping: { email: emailColumn.trim() },
          consentSource: 'Campaign upload with documented consent',
        }),
      });
      setImportSummary(summary);
      if (summary.listId) {
        setLists(previous => [...previous, {
          id: summary.listId, name: listName, recipientCount: summary.addedToListCount,
        }]);
        setCampaign(previous => ({ ...previous, targetListId: summary.listId }));
      }
    } catch (err: any) {
      alert(`Could not import audience: ${err.message}`);
    } finally {
      setScanning(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || scanning || !campaign.targetListId || !campaign.htmlContent.trim()) return;
    try {
      setLoading(true);
      await apiRequest('/campaigns', {
        method: 'POST',
        body: JSON.stringify({
          ...campaign,
          ...formatMessage(campaign.htmlContent),
          name: campaign.subject.trim(),
        }),
      });
      navigate(`/campaigns`);
    } catch (err: any) {
      alert(`Failed to create campaign: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  // Mock preview rendering
  const renderPreviewHtml = () => {
    return formatMessage(campaign.htmlContent).htmlContent
      .replace(/\{\{firstName\}\}/g, 'David')
      .replace(/\{\{lastName\}\}/g, 'Adeyemi')
      .replace(/\{\{organisation\}\}/g, 'TechCorp Global')
      .replace(/\{\{email\}\}/g, 'david@techcorp.com')
      .replace(/\{\{unsubscribeUrl\}\}/g, 'https://app.yourdomain.com/unsubscribe?test=true')
      .replace(/\{\{physicalPostalAddress\}\}/g, '100 Tech Innovation Blvd, Lagos, Nigeria');
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Create campaign</h1>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Campaign Settings Grid */}
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="campaign-subject" className="block text-xs font-semibold text-slate-700 mb-1">Subject</label>
              <input
                id="campaign-subject"
                type="text"
                value={campaign.subject}
                onChange={(e) => setCampaign({ ...campaign, subject: e.target.value })}
                placeholder="Important updates for {{firstName}}"
                className="w-full text-sm border p-2 rounded-lg"
                required
              />
            </div>

            <div>
              <label htmlFor="campaign-sender-name" className="block text-xs font-semibold text-slate-700 mb-1">Sender name</label>
              <input
                id="campaign-sender-name"
                type="text"
                value={campaign.senderName}
                onChange={(e) => setCampaign({ ...campaign, senderName: e.target.value })}
                className="w-full text-sm border p-2 rounded-lg"
                required
              />
            </div>

            <div>
              <label htmlFor="campaign-sender-email" className="block text-xs font-semibold text-slate-700 mb-1">Sender email</label>
              <input
                id="campaign-sender-email"
                type="email"
                value={campaign.senderEmail}
                onChange={(e) => setCampaign({ ...campaign, senderEmail: e.target.value })}
                className="w-full text-sm border p-2 rounded-lg"
                required
              />
            </div>
          </div>

          <div>
            <label htmlFor="campaign-audience" className="block text-xs font-semibold text-slate-700 mb-1">Audience</label>
            <select
              id="campaign-audience"
              value={campaign.targetListId}
              onChange={(e) => setCampaign({ ...campaign, targetListId: e.target.value })}
              className="w-full text-sm border p-2 rounded-lg bg-white"
              required
            >
              <option value="">Select a list or upload one below</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name} ({l.recipientCount} subscribers)
                </option>
              ))}
            </select>
          </div>

          <fieldset disabled={scanning || loading} className="rounded-lg border border-slate-200 p-4 space-y-3">
            <legend className="px-1 text-sm font-semibold">Import a list for this campaign</legend>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs font-semibold text-slate-700">
                CSV or Excel file
                <input className="block mt-1" type="file" accept=".csv,.xlsx,.xls"
                  onChange={event => setAudienceFile(event.target.files?.[0] ?? null)} />
              </label>
              <label className="text-xs font-semibold text-slate-700">
                Email column header
                <input className="block mt-1 rounded-lg border p-2" value={emailColumn}
                  onChange={event => setEmailColumn(event.target.value)} />
              </label>
              <button type="button" onClick={scanAudience}
                disabled={!audienceFile || !emailColumn.trim() || !consentConfirmed}
                className="rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50">
                {scanning ? 'Scanning…' : 'Scan and import'}
              </button>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={consentConfirmed}
                onChange={event => setConsentConfirmed(event.target.checked)} />
              These recipients have consented to receive campaign emails.
            </label>
            {importSummary && (
              <div className="text-sm text-slate-700" role="status">
                <p>{importSummary.addedToListCount} added, {importSummary.invalidEmailCount} invalid or unverified,
                  {' '}{importSummary.duplicateCount} duplicate,
                  {' '}{importSummary.validRecords - importSummary.addedToListCount} ineligible.</p>
                {importSummary.errors.length > 0 && (
                  <details className="mt-1">
                    <summary>Skipped row details (up to 50)</summary>
                    <ul className="mt-1 list-disc pl-5">
                      {importSummary.errors.map(({ row, reason }) => (
                        <li key={row}>Row {row} · {reason}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
          </fieldset>

          {/* Template Preset Selector */}
          {templates.length > 0 && (
            <div>
              <label htmlFor="campaign-template" className="block text-xs font-semibold text-slate-700 mb-1">Template (optional)</label>
              <select
                id="campaign-template"
                value={campaign.templateId}
                onChange={(e) => handleTemplateSelect(e.target.value)}
                className="w-full text-sm border p-2 rounded-lg bg-white"
              >
                <option value="">No template</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.category || 'General'})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Email Content Editor & Live Layout Preview */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50">
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => setActiveTab('editor')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-1.5 transition-colors ${
                  activeTab === 'editor' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Code className="w-3.5 h-3.5" />
                <span>Message</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('preview')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-1.5 transition-colors ${
                  activeTab === 'preview' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Preview</span>
              </button>
            </div>

            {activeTab === 'editor' && (
              <div className="flex items-center space-x-1.5 flex-wrap">
                <span className="text-xs text-slate-400 flex items-center mr-1">
                  <Tag className="w-3.5 h-3.5 mr-1" /> Insert Variable:
                </span>
                {['firstName', 'lastName', 'organisation', 'email', 'unsubscribeUrl'].map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => insertVariable(tag)}
                    className="px-2 py-1 bg-white border border-slate-200 rounded text-[11px] font-mono text-indigo-600 hover:bg-indigo-50"
                  >
                    {`{{${tag}}}`}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="p-4">
            {activeTab === 'editor' ? (
              <textarea
                value={campaign.htmlContent}
                onChange={(e) => setCampaign({ ...campaign, htmlContent: e.target.value, plainTextContent: '' })}
                aria-label="Email message"
                placeholder="Write or paste your email message"
                rows={12}
                className="w-full font-mono text-xs border border-slate-200 rounded-lg p-4 bg-slate-900 text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                required
              />
            ) : (
              <div className="flex justify-center bg-slate-100 p-6 rounded-lg min-h-[450px]">
                <div className="w-full max-w-[650px] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                  <div className="truncate border-b bg-slate-100 p-3 text-xs text-slate-600">
                    {campaign.subject || 'Email preview'}
                  </div>
                  <iframe
                    title="Email Preview"
                    sandbox=""
                    srcDoc={renderPreviewHtml()}
                    className="w-full h-[500px] border-none"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Submit Actions */}
        <div className="flex items-center justify-end space-x-3 pt-4 border-t">
          <button
            type="button"
            onClick={() => navigate('/campaigns')}
            className="px-5 py-2.5 border border-slate-300 rounded-lg text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={loading || scanning || !campaign.targetListId || !campaign.htmlContent.trim()}
            className="px-6 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 shadow-md shadow-indigo-500/20 flex items-center space-x-2 disabled:opacity-50"
          >
            <Send className="w-4 h-4" />
            <span>{loading ? 'Saving...' : 'Save campaign'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
