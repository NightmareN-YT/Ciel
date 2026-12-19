import FilesPage from './FilesPage.jsx';
import LibraryPage from './LibraryPage.jsx';
import PageHeader from './PageHeader.jsx';
import SkillsPage from './SkillsPage.jsx';
import Tabs from './Tabs.jsx';

// "Library": your documents (the model answers from them) and your skills (the model follows them), on one page.
export default function KnowledgePage({ tab, onTab, onBack, settings, setSettings, jobs, version, onChanged, chats }) {
  return (
    <div className="page">
      <PageHeader title="Library" onBack={onBack} />
      <Tabs tabs={[{ id: 'docs', label: 'Documents' }, { id: 'skills', label: 'Skills' }, { id: 'files', label: 'Files' }]} value={tab} onChange={onTab} />
      {tab === 'skills' ? (
        <SkillsPage embedded settings={settings} setSettings={setSettings} />
      ) : tab === 'files' ? (
        <FilesPage chats={chats} />
      ) : (
        <LibraryPage embedded settings={settings} setSettings={setSettings} jobs={jobs} version={version} onChanged={onChanged} />
      )}
    </div>
  );
}
