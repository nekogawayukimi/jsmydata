import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { createBrowserRouter, Navigate, RouterProvider, useParams } from 'react-router';
import { Layout } from './components/Layout';
import { Browse } from './pages/Browse';
import { Loading } from './components/Message';
import { CreateTable, TableColumns } from './pages/ColumnsForm';
import { CreateView, DatabaseOperations, TableOperations } from './pages/Operations';
import { DatabaseStructure } from './pages/DatabaseStructure';
import { DbSearch } from './pages/DbSearch';
import { Insert } from './pages/Insert';
import { SqlPage } from './pages/SqlPage';
import { TableSearch } from './pages/TableSearch';
import { Home } from './pages/Home';
import { Login } from './pages/Login';
import { Placeholder } from './pages/Placeholder';
import { ServerDatabases } from './pages/ServerDatabases';
import { TableStructure } from './pages/TableStructure';
import { DATABASE_TABS, SERVER_TABS, TABLE_TABS, type TabDef } from './routes';

// Écrans moins fréquents (import / export, administration) chargés à la demande.
const ExportPage = lazy(() => import('./pages/ExportPage').then((m) => ({ default: m.ExportPage })));
const ImportPage = lazy(() => import('./pages/ImportPage').then((m) => ({ default: m.ImportPage })));
const StatusPage = lazy(() => import('./pages/admin/StatusPage').then((m) => ({ default: m.StatusPage })));
const UsersPage = lazy(() => import('./pages/admin/UsersPage').then((m) => ({ default: m.UsersPage })));
const ReplicationPage = lazy(() =>
  import('./pages/admin/ReplicationPage').then((m) => ({ default: m.ReplicationPage })),
);
const VariablesPage = lazy(() =>
  import('./pages/admin/VariablesPage').then((m) => ({ default: m.VariablesPage })),
);
const PrivilegesPage = lazy(() =>
  import('./pages/admin/PrivilegesPage').then((m) => ({ default: m.PrivilegesPage })),
);
const CharsetsPage = lazy(() => import('./pages/admin/InfoPages').then((m) => ({ default: m.CharsetsPage })));
const EnginesPage = lazy(() => import('./pages/admin/InfoPages').then((m) => ({ default: m.EnginesPage })));
const PluginsPage = lazy(() => import('./pages/admin/InfoPages').then((m) => ({ default: m.PluginsPage })));
const BinlogPage = lazy(() => import('./pages/admin/InfoPages').then((m) => ({ default: m.BinlogPage })));

function TabPage<K extends string>({
  tabs,
  screens,
}: {
  tabs: TabDef<K>[];
  screens: Partial<Record<K, () => React.ReactNode>>;
}) {
  const { t } = useTranslation();
  const { tab } = useParams();
  const def = tabs.find((x) => x.key === tab);
  if (!def) return <Navigate to=".." relative="path" replace />;
  const screen = screens[def.key];
  return screen ? (
    <Suspense fallback={<Loading />}>{screen()}</Suspense>
  ) : (
    <Placeholder tabLabel={t(`tabs.${def.label}`)} lot={def.lot} />
  );
}

const router = createBrowserRouter([
  { path: '/login', element: <Login /> },
  {
    path: '/',
    element: <Layout />,
    children: [
      { index: true, element: null },
      { path: 'server/:srv', element: <Home /> },
      {
        path: 'server/:srv/:tab',
        element: (
          <TabPage
            tabs={SERVER_TABS}
            screens={{
              databases: () => <ServerDatabases />,
              sql: () => <SqlPage />,
              export: () => <ExportPage scope="server" />,
              import: () => <ImportPage scope="server" />,
              status: () => <StatusPage />,
              users: () => <UsersPage />,
              replication: () => <ReplicationPage />,
              variables: () => <VariablesPage />,
              charsets: () => <CharsetsPage />,
              engines: () => <EnginesPage />,
              plugins: () => <PluginsPage />,
              binlog: () => <BinlogPage />,
            }}
          />
        ),
      },
      { path: 'server/:srv/db/:db/create-table', element: <CreateTable /> },
      { path: 'server/:srv/db/:db/create-view', element: <CreateView /> },
      { path: 'server/:srv/db/:db/table/:table/columns', element: <TableColumns /> },
      {
        path: 'server/:srv/db/:db/:tab',
        element: (
          <TabPage
            tabs={DATABASE_TABS}
            screens={{
              structure: () => <DatabaseStructure />,
              sql: () => <SqlPage />,
              search: () => <DbSearch />,
              operations: () => <DatabaseOperations />,
              export: () => <ExportPage scope="database" />,
              import: () => <ImportPage scope="database" />,
              privileges: () => <PrivilegesPage scope="database" />,
            }}
          />
        ),
      },
      {
        path: 'server/:srv/db/:db/table/:table/:tab',
        element: (
          <TabPage
            tabs={TABLE_TABS}
            screens={{
              browse: () => <Browse />,
              structure: () => <TableStructure />,
              sql: () => <SqlPage />,
              search: () => <TableSearch />,
              insert: () => <Insert />,
              operations: () => <TableOperations />,
              export: () => <ExportPage scope="table" />,
              import: () => <ImportPage scope="table" />,
              privileges: () => <PrivilegesPage scope="table" />,
            }}
          />
        ),
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
