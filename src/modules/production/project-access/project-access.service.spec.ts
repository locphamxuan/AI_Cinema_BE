import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { ProjectAccessService } from './project-access.service';

const project = { id: 'm1', managerId: 'owner', movie: { title: 'Phim' } };
const as = (id: string, role = 'CONTENT_MANAGER') => ({ id, role }) as AuthenticatedUser;

function setup() {
  const prisma = {
    movieProject: { findUnique: jest.fn().mockResolvedValue(project) },
    episode: { findUnique: jest.fn().mockResolvedValue({ id: 'e1', movie: { id: 'm1', project } }) },
  };
  const accessControl = {
    permissionsOf: jest.fn((role: string) =>
      Promise.resolve(new Set(role === 'ADMIN' ? [PERMISSION.PROJECT_READ_ALL, PERMISSION.PROJECT_OVERSEE] : [])),
    ),
  };
  return { service: new ProjectAccessService(prisma as never, accessControl as never), prisma };
}

describe('ProjectAccessService', () => {
  it('lets only the Content Manager in charge change the project', async () => {
    const { service } = setup();

    await expect(service.project('m1', as('owner'), 'manager')).resolves.toBe(project);
    await expect(service.episode('e1', as('owner'), 'manager')).resolves.toBeTruthy();
    await expect(service.project('m1', as('admin', 'ADMIN'), 'manager')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('hides a project from another Content Manager', async () => {
    const { service } = setup();

    await expect(service.project('m1', as('other'), 'read')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.episode('e1', as('other'), 'read')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lets the Admin read every project and oversee it', async () => {
    const { service } = setup();

    await expect(service.project('m1', as('admin', 'ADMIN'), 'read')).resolves.toBe(project);
    await expect(service.oversees(as('admin', 'ADMIN'))).resolves.toBe(true);
    await expect(service.oversees(as('owner'))).resolves.toBe(false);
    // A movie the Admin deleted is listed to nobody.
    const kept = { status: { not: 'DELETED' } };
    await expect(service.readableWhere(as('admin', 'ADMIN'))).resolves.toEqual(kept);
    await expect(service.readableWhere(as('owner'))).resolves.toEqual({ ...kept, managerId: 'owner' });
  });
});
