import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { useAuthStore } from './store/authStore';
import { useThemeStore } from './store/themeStore';
import { useEffect, lazy, Suspense } from 'react';
import { renewSession } from './utils/api';

import Layout from './components/Layout/Layout';
import TopLoadingBar from './components/Common/TopLoadingBar';
import ErrorBoundary from './components/ErrorBoundary';
import Login from './pages/Login';
const loadDashboard = () => import('./pages/Dashboard/Dashboard');
const loadProducts = () => import('./pages/Products/Products');
const Dashboard = lazy(loadDashboard);
const Products = lazy(loadProducts);
const Categories = lazy(() => import('./pages/Categories/Categories'));
const Suppliers = lazy(() => import('./pages/Suppliers/Suppliers'));
const Customers = lazy(() => import('./pages/Customers/Customers'));
const Purchases = lazy(() => import('./pages/Purchases/Purchases'));
const Challans = lazy(() => import('./pages/Challans/Challans'));
const Invoices = lazy(() => import('./pages/Invoices/Invoices'));
const ViewChallan = lazy(() => import('./pages/Public/ViewChallan'));
const Inventory = lazy(() => import('./pages/Inventory/Inventory'));
const LowStock = lazy(() => import('./pages/Inventory/LowStock'));
const Adjustments = lazy(() => import('./pages/Inventory/Adjustments'));
const Reports = lazy(() => import('./pages/Reports/Reports'));
const Users = lazy(() => import('./pages/Users/Users'));
const Settings = lazy(() => import('./pages/Settings'));
const Audit = lazy(() => import('./pages/Audit'));
const AttendanceDashboard = lazy(() => import('./pages/Attendance/AttendanceDashboard'));
const AttendanceReport = lazy(() => import('./pages/Attendance/AttendanceReport'));
const Employees = lazy(() => import('./pages/Attendance/Employees'));
const DeviceSettings = lazy(() => import('./pages/Attendance/DeviceSettings'));
const ProductPublicPage = lazy(() => import('./pages/Products/ProductPublicPage'));
const DownloadApp = lazy(() => import('./pages/DownloadApp/DownloadApp'));
const Complaints = lazy(() => import('./pages/Complaints/Complaints'));
const PurchaseBills = lazy(() => import('./pages/PurchaseBills/PurchaseBills'));
const Accounts = lazy(() => import('./pages/Accounts/Accounts'));
const DayBook = lazy(() => import('./pages/Accounts/DayBook'));

const PageLoading = () => <div className="page-loading" role="status" aria-label="Loading"><span className="spinner" /></div>;

// Warm up the most used pages after the first screen shows.
if (typeof window !== 'undefined') {
  const warm = () => { loadDashboard().catch(() => {}); loadProducts().catch(() => {}); };
  window.requestIdleCallback ? window.requestIdleCallback(warm) : setTimeout(warm, 2000);
}

const ProtectedRoute = ({ children }) => {
  const { user } = useAuthStore();
  return user ? children : <Navigate to="/login" replace />;
};

export default function App() {
  const { theme } = useThemeStore();

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Renew the session each time the site opens, so it never runs out while in use.
  useEffect(() => {
    if (localStorage.getItem('refreshToken')) renewSession().catch(() => {});
  }, []);

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <TopLoadingBar />
        <Toaster
          position="top-center"
          gutter={8}
          toastOptions={{
            duration: 3500,
            style: {
              background: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border)',
              borderRadius: '10px',
              fontSize: '13.5px',
              fontWeight: 500,
              padding: '10px 14px',
              boxShadow: 'var(--shadow-lg)',
            },
            success: { iconTheme: { primary: 'var(--green)', secondary: 'var(--bg-card)' } },
            error: { iconTheme: { primary: 'var(--red)', secondary: 'var(--bg-card)' } },
          }}
        />
        <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/view-challan/:id" element={<ViewChallan />} />
          <Route path="/" element={<ProtectedRoute><Layout /></ProtectedRoute>}>
            <Route index element={<Dashboard />} />
            <Route path="products" element={<Products />} />
            <Route path="categories" element={<Categories />} />
            <Route path="suppliers" element={<Suppliers />} />
            <Route path="customers" element={<Customers />} />
            <Route path="purchases" element={<Purchases />} />
            <Route path="challans" element={<Challans />} />
            <Route path="invoices" element={<Invoices />} />
            <Route path="inventory" element={<Inventory />} />
            <Route path="low-stock" element={<LowStock />} />
            <Route path="adjustments" element={<Adjustments />} />
            <Route path="reports" element={<Reports />} />
            <Route path="users" element={<Users />} />
            <Route path="audit" element={<Audit />} />
            <Route path="complaints" element={<Complaints />} />
            <Route path="purchase-bills" element={<PurchaseBills />} />
            <Route path="accounts" element={<Accounts />} />
            <Route path="day-book" element={<DayBook />} />
            <Route path="settings" element={<Settings />} />
            <Route path="download" element={<DownloadApp />} />
            <Route path="attendance" element={<AttendanceDashboard />} />
            <Route path="attendance/report" element={<AttendanceReport />} />
            <Route path="attendance/employees" element={<Employees />} />
            <Route path="attendance/devices" element={<DeviceSettings />} />
          </Route>
          {/* Public QR scan route — no auth required */}
          <Route path="/p/:id" element={<ProductPublicPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
