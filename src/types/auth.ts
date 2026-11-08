/** /api/auth/me is CallerContext; it does not return username or roles. */
export interface CurrentUser {
  tenantId: string
  callerType: 'USER' | 'APPLICATION'
  callerId: string
}

export type AuthStatus = 'checking' | 'anonymous' | 'authenticated' | 'unavailable'
