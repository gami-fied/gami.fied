'use client';

import { apiFetch, queryClient } from '@/lib/api-client';
import React, { createContext, useContext, useEffect, useState, useRef, ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth-client';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  role?: string;
  /** Set for a live demo on a demo instance: when it and everything in it are deleted. */
  demoExpiresAt?: string | null;
}

export interface Project {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  allowedOrigins?: string[];
  environment?: 'production' | 'staging' | 'development';
  promotesToProjectId?: string | null;
}

interface DashboardContextType {
  session: ReturnType<typeof authClient.useSession>['data'];
  isPending: boolean;
  organizations: Organization[];
  selectedOrg: Organization | null;
  setSelectedOrg: (org: Organization | null) => void;
  projects: Project[];
  selectedProject: Project | null;
  setSelectedProject: (project: Project | null) => void;
  fetchOrganizations: () => Promise<Organization[]>;
  fetchProjects: (orgId: string) => Promise<Project[]>;
  createOrganization: (name: string, slug: string) => Promise<Organization>;
  createProject: (orgId: string, name: string, slug: string) => Promise<Project>;
  logout: () => Promise<void>;
  error: string | null;
  setError: (err: string | null) => void;
  loadingOrgs: boolean;
  loadingProjects: boolean;
  /** True when projects could not load, which is different from having none. */
  projectsFailed: boolean;
  isPlatformAdmin: boolean;
}

interface BootstrapData {
  organizations: Organization[];
  organizationId: string | null;
  projects: Project[];
  isPlatformAdmin: boolean;
}

const ORG_STORAGE_KEY = 'gami.selectedOrgId';
const PROJECT_STORAGE_KEY = 'gami.selectedProjectId';

const DashboardContext = createContext<DashboardContextType | undefined>(undefined);

/** Preserve reference identity only when all fields match, avoiding modal resets while keeping saved updates live. */
function keepUnchangedSelection<T extends { id: string }>(prev: T | null, target: T | null): T | null {
  return prev && target && prev.id === target.id && JSON.stringify(prev) === JSON.stringify(target)
    ? prev
    : target;
}

export function DashboardProvider({ children }: { children: ReactNode }) {
  const { data: session, isPending, error: sessionError } = authClient.useSession();
  const router = useRouter();
  const pathname = usePathname();

  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [selectedOrg, setSelectedOrg] = useState<Organization | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = useState<Project | null>(null);

  const [loadingOrgs, setLoadingOrgs] = useState(true);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep a stable ref of current selected IDs to avoid unnecessary object reference updates
  const selectedOrgIdRef = useRef<string | null>(null);
  const selectedProjectIdRef = useRef<string | null>(null);

  selectedOrgIdRef.current = selectedOrg?.id || null;
  selectedProjectIdRef.current = selectedProject?.id || null;

  // Remembered per browser, so a refresh returns to the same workspace.
  useEffect(() => {
    if (selectedOrg) localStorage.setItem(ORG_STORAGE_KEY, selectedOrg.id);
  }, [selectedOrg]);

  useEffect(() => {
    if (selectedProject) localStorage.setItem(PROJECT_STORAGE_KEY, selectedProject.id);
  }, [selectedProject]);

  // Keeps the address shareable as `?project=<id>`, on every page.
  useEffect(() => {
    if (!selectedProject) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('project') === selectedProject.id) return;
    url.searchParams.set('project', selectedProject.id);
    window.history.replaceState(window.history.state, '', url);
  }, [selectedProject, pathname]);

  // Unauthenticated user redirect protection
  useEffect(() => {
    // A failed check isn't a signed-out user, so a brief API blip doesn't end the visit.
    if (!isPending && session === null && !sessionError) {
      router.replace('/login');
    }
  }, [session, isPending, sessionError, router]);

  // Fetch organizations only when the authenticated user ID changes
  const userId = session?.user?.id;
  useEffect(() => {
    if (userId) {
      fetchOrganizations();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const applyProjects = (data: Project[]) => {
    setProjects(data);
    setProjectsFailed(false);

    const linkedId = new URLSearchParams(window.location.search).get('project');
    const currentId =
      selectedProjectIdRef.current ?? linkedId ?? localStorage.getItem(PROJECT_STORAGE_KEY);
    const targetProject = data.find((p) => p.id === currentId) ?? data[0] ?? null;

    // Preserve reference only when unchanged so modal resets are avoided while saved updates apply immediately
    setSelectedProject((prev) => keepUnchangedSelection(prev, targetProject));
  };

  /** Loads organizations and the active one's projects in a single request. */
  const fetchOrganizations = async (): Promise<Organization[]> => {
    setLoadingOrgs(true);
    try {
      const currentId = selectedOrgIdRef.current ?? localStorage.getItem(ORG_STORAGE_KEY);
      const query = currentId ? `?organizationId=${encodeURIComponent(currentId)}` : '';
      const res = await apiFetch(`/api/bootstrap${query}`, { credentials: 'include' });
      if (!res.ok) {
        setProjectsFailed(true);
        return [];
      }

      const data: BootstrapData = await res.json();
      const targetOrg = data.organizations.find((o) => o.id === data.organizationId) ?? null;
      setOrganizations(data.organizations);
      setIsPlatformAdmin(data.isPlatformAdmin);
      setSelectedOrg((prev) => keepUnchangedSelection(prev, targetOrg));
      applyProjects(data.projects);
      return data.organizations;
    } catch {
      setProjectsFailed(true);
      setError('Failed to load your workspace');
    } finally {
      setLoadingOrgs(false);
    }
    return [];
  };

  const fetchProjects = async (orgId: string): Promise<Project[]> => {
    setLoadingProjects(true);
    try {
      const res = await apiFetch(`/api/projects?organizationId=${orgId}`, {
        credentials: 'include',
      });
      if (res.ok) {
        const data: Project[] = await res.json();
        applyProjects(data);
        return data;
      }
    } catch {
      setProjectsFailed(true);
      setError('Failed to fetch projects');
    } finally {
      setLoadingProjects(false);
    }
    return [];
  };

  const createOrganization = async (name: string, slug: string): Promise<Organization> => {
    const res = await apiFetch('/api/organizations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ name, slug }),
    });

    if (res.ok) {
      const data = await res.json();
      const newOrg: Organization = {
        ...data,
        role: data.role || 'owner',
      };
      setOrganizations((prev) => [...prev, newOrg]);
      setSelectedOrg(newOrg);
      setProjects([]);
      setSelectedProject(null);
      await fetchProjects(newOrg.id);
      return newOrg;
    } else {
      const err = await res.json();
      throw new Error(err.message || 'Failed to create organization');
    }
  };

  const createProject = async (orgId: string, name: string, slug: string): Promise<Project> => {
    const res = await apiFetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ organizationId: orgId, name, slug }),
    });

    if (res.ok) {
      const newPrj: Project = await res.json();
      setProjects((prev) => [...prev, newPrj]);
      setSelectedProject(newPrj);
      return newPrj;
    } else {
      const err = await res.json();
      throw new Error(err.message || 'Failed to create project');
    }
  };

  const logout = async () => {
    await authClient.signOut();
    queryClient.clear();
    router.replace('/login');
  };

  return (
    <DashboardContext.Provider
      value={{
        session,
        isPending,
        organizations,
        selectedOrg,
        setSelectedOrg: (org) => {
          setSelectedOrg(org);
          if (org) fetchProjects(org.id);
        },
        projects,
        selectedProject,
        setSelectedProject,
        fetchOrganizations,
        fetchProjects,
        createOrganization,
        createProject,
        logout,
        error,
        setError,
        loadingOrgs,
        loadingProjects,
        projectsFailed,
        isPlatformAdmin,
      }}
    >
      {children}
    </DashboardContext.Provider>
  );
}

export function useDashboard() {
  const context = useContext(DashboardContext);
  if (!context) {
    throw new Error('useDashboard must be used within a DashboardProvider');
  }
  return context;
}
