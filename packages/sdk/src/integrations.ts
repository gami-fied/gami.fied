import type { HttpClient } from './http.js';
import type {
  CreateIntegrationParams,
  GetTemplatesResponse,
  IntegrationDeliveryRecord,
  IntegrationRecord,
  ListIntegrationDeliveriesParams,
  ListIntegrationDeliveriesResponse,
  PreviewTemplateParams,
  PreviewTemplateResponse,
  RequestOptions,
  UpdateIntegrationParams,
  UpdateTemplatesParams,
} from './types.js';

export class IntegrationsResource {
  constructor(private readonly http: HttpClient) {}

  public async list(projectId: string, options?: RequestOptions): Promise<IntegrationRecord[]> {
    const res = await this.http.request<{ integrations: IntegrationRecord[] }>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations`,
      signal: options?.signal,
    });
    return res.integrations;
  }

  public async get(
    projectId: string,
    integrationId: string,
    options?: RequestOptions
  ): Promise<IntegrationRecord> {
    const res = await this.http.request<{ integration: IntegrationRecord }>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}`,
      signal: options?.signal,
    });
    return res.integration;
  }

  public async create(
    projectId: string,
    params: CreateIntegrationParams,
    options?: RequestOptions
  ): Promise<IntegrationRecord> {
    const res = await this.http.request<{ integration: IntegrationRecord }>({
      method: 'POST',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations`,
      body: params,
      signal: options?.signal,
    });
    return res.integration;
  }

  public async update(
    projectId: string,
    integrationId: string,
    params: UpdateIntegrationParams,
    options?: RequestOptions
  ): Promise<IntegrationRecord> {
    const res = await this.http.request<{ integration: IntegrationRecord }>({
      method: 'PATCH',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}`,
      body: params,
      signal: options?.signal,
    });
    return res.integration;
  }

  public async delete(
    projectId: string,
    integrationId: string,
    options?: RequestOptions
  ): Promise<boolean> {
    const res = await this.http.request<{ success: boolean }>({
      method: 'DELETE',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}`,
      signal: options?.signal,
    });
    return res.success;
  }

  public async enable(
    projectId: string,
    integrationId: string,
    options?: RequestOptions
  ): Promise<IntegrationRecord> {
    const res = await this.http.request<{ integration: IntegrationRecord }>({
      method: 'POST',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/enable`,
      signal: options?.signal,
    });
    return res.integration;
  }

  public async disable(
    projectId: string,
    integrationId: string,
    options?: RequestOptions
  ): Promise<IntegrationRecord> {
    const res = await this.http.request<{ integration: IntegrationRecord }>({
      method: 'POST',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/disable`,
      signal: options?.signal,
    });
    return res.integration;
  }

  public async test(
    projectId: string,
    integrationId: string,
    options?: RequestOptions
  ): Promise<boolean> {
    const res = await this.http.request<{ success: boolean }>({
      method: 'POST',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/test`,
      signal: options?.signal,
    });
    return res.success;
  }

  public async listDeliveries(
    projectId: string,
    integrationId: string,
    params?: ListIntegrationDeliveriesParams,
    options?: RequestOptions
  ): Promise<ListIntegrationDeliveriesResponse> {
    return this.http.request<ListIntegrationDeliveriesResponse>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/deliveries`,
      query: {
        page: params?.page,
        limit: params?.limit,
        status: params?.status,
      },
      signal: options?.signal ?? params?.signal,
    });
  }

  public async replayDelivery(
    projectId: string,
    integrationId: string,
    deliveryId: string,
    options?: RequestOptions
  ): Promise<IntegrationDeliveryRecord> {
    const res = await this.http.request<{ success: boolean; delivery: IntegrationDeliveryRecord }>({
      method: 'POST',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/deliveries/${encodeURIComponent(deliveryId)}/replay`,
      signal: options?.signal,
    });
    return res.delivery;
  }

  public async getTemplates(
    projectId: string,
    integrationId: string,
    options?: RequestOptions
  ): Promise<GetTemplatesResponse> {
    return this.http.request<GetTemplatesResponse>({
      method: 'GET',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/templates`,
      signal: options?.signal,
    });
  }

  public async updateTemplates(
    projectId: string,
    integrationId: string,
    params: UpdateTemplatesParams,
    options?: RequestOptions
  ): Promise<IntegrationRecord> {
    const res = await this.http.request<{ integration: IntegrationRecord }>({
      method: 'PUT',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/templates`,
      body: params,
      signal: options?.signal,
    });
    return res.integration;
  }

  public async resetTemplates(
    projectId: string,
    integrationId: string,
    eventType?: string,
    options?: RequestOptions
  ): Promise<IntegrationRecord> {
    const res = await this.http.request<{ success: boolean; integration: IntegrationRecord }>({
      method: 'POST',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/templates/reset`,
      body: { eventType },
      signal: options?.signal,
    });
    return res.integration;
  }

  public async previewTemplate(
    projectId: string,
    integrationId: string,
    params: PreviewTemplateParams,
    options?: RequestOptions
  ): Promise<PreviewTemplateResponse> {
    return this.http.request<PreviewTemplateResponse>({
      method: 'POST',
      path: `/api/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(integrationId)}/templates/preview`,
      body: params,
      signal: options?.signal,
    });
  }
}
