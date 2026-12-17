import { NextFunction, Request, Response } from 'express';
import {
  AuthError,
  AuthForbiddenError,
  AuthUnauthorizedError,
  AuthenticatedSubject,
  PactParticipants,
  PactRole,
} from './types';
import { normalizeStellarAddress } from './signature';
import { AuthService } from './service';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedSubject;
    }
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

export function handleAuthError(res: Response, error: unknown): boolean {
  if (error instanceof AuthError) {
    res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
    });
    return true;
  }
  return false;
}

export function requireAuth(authService: AuthService) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Bearer authentication token is required',
      });
      return;
    }

    try {
      req.auth = await authService.authenticateToken(token);
      next();
    } catch (error) {
      if (handleAuthError(res, error)) return;
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Invalid authentication token',
      });
    }
  };
}

export function optionalAuth(authService: AuthService) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const token = extractBearerToken(req);
    if (!token) {
      next();
      return;
    }
    try {
      req.auth = await authService.authenticateToken(token);
    } catch {
      // Leave req.auth undefined when optional token is invalid
    }
    next();
  };
}

export function getSubjectAddresses(subject: AuthenticatedSubject): string[] {
  const set = new Set<string>([normalizeStellarAddress(subject.primaryAddress)]);
  for (const addr of subject.linkedAddresses) {
    set.add(normalizeStellarAddress(addr));
  }
  return Array.from(set);
}

export function subjectControlsAddress(
  subject: AuthenticatedSubject | undefined,
  address: string | null | undefined,
): boolean {
  if (!subject || !address) return false;
  const target = normalizeStellarAddress(address);
  return getSubjectAddresses(subject).includes(target);
}

export function resolvePactRole(
  subject: AuthenticatedSubject | undefined,
  participants: PactParticipants,
): PactRole | null {
  if (!subject) return null;

  const seller = participants.seller ?? participants.issuer;
  if (subjectControlsAddress(subject, seller)) return 'seller';

  const buyer = participants.buyer ?? participants.counterparty;
  if (subjectControlsAddress(subject, buyer)) return 'buyer';

  if (subjectControlsAddress(subject, participants.resolver)) return 'resolver';

  return null;
}

export function assertPactAccess(
  subject: AuthenticatedSubject | undefined,
  participants: PactParticipants,
  allowedRoles: readonly PactRole[] = ['buyer', 'seller', 'resolver'],
): PactRole {
  if (!subject) {
    throw new AuthUnauthorizedError('UNAUTHORIZED', 'Authentication required');
  }
  const role = resolvePactRole(subject, participants);
  if (!role || !allowedRoles.includes(role)) {
    throw new AuthForbiddenError(
      'PACT_ACCESS_DENIED',
      'Authenticated wallet is not authorized to access this pact record',
    );
  }
  return role;
}
