import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Patch, Post } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { Public } from 'src/common/decorators/public.decorator';
import { OAuthOpen } from 'src/modules/identity/oauth/oauth-scope.guard';
import { appConfig } from 'src/config/config.module';
import { AuthService } from './auth.service';
import { AuthProfileDto, AuthSessionDto } from './dto/auth-session.dto';
import { ForgotPasswordRequestDto } from './dto/forgot-password.request.dto';
import { GoogleLoginRequestDto } from './dto/google-login.request.dto';
import { LoginRequestDto } from './dto/login.request.dto';
import { ChangeMyPasswordRequestDto, UpdateMyProfileRequestDto } from './dto/profile.request.dto';
import { RefreshTokenRequestDto } from './dto/refresh-token.request.dto';
import { RegisterRequestDto } from './dto/register.request.dto';
import { ResetPasswordRequestDto } from './dto/reset-password.request.dto';
import { PasswordResetService } from './password-reset.service';

// Guessing passwords or refresh tokens is limited far below the API-wide rate.
const authRateLimit = {
  default: { limit: () => appConfig().rateLimit.authLimit, ttl: () => appConfig().rateLimit.ttlMs },
};

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  @Public()
  @Throttle(authRateLimit)
  @Post('register')
  @ApiOperation({ summary: 'Create a member account (18+, BR-48) and sign it in' })
  @ApiOkResponse({ type: AuthSessionDto })
  register(@Body() dto: RegisterRequestDto, @Headers('x-device-id') device?: string) {
    return this.authService.register(dto, deviceKeyOf(device));
  }

  @Public()
  @Throttle(authRateLimit)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AuthSessionDto })
  login(@Body() dto: LoginRequestDto, @Headers('x-device-id') device?: string) {
    return this.authService.login(dto, deviceKeyOf(device));
  }

  @Public()
  @Throttle(authRateLimit)
  @Post('google')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in or sign up with a Google ID token' })
  @ApiOkResponse({ type: AuthSessionDto })
  google(@Body() dto: GoogleLoginRequestDto, @Headers('x-device-id') device?: string) {
    return this.authService.googleLogin(dto, deviceKeyOf(device));
  }

  @Public()
  @Throttle(authRateLimit)
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Swap a refresh token for a new token pair (the old one stops working)' })
  @ApiOkResponse({ type: AuthSessionDto })
  refresh(@Body() dto: RefreshTokenRequestDto) {
    return this.authService.refresh(dto.refreshToken);
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke a refresh token' })
  logout(@Body() dto: RefreshTokenRequestDto) {
    return this.authService.logout(dto.refreshToken);
  }

  @Public()
  @Throttle(authRateLimit)
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'E-mail a password-reset OTP; answers the same whether or not the account exists' })
  forgotPassword(@Body() dto: ForgotPasswordRequestDto) {
    return this.passwordReset.request(dto.email);
  }

  @Public()
  @Throttle(authRateLimit)
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: AuthSessionDto })
  @ApiOperation({ summary: 'Reset the password using the OTP emailed to the account' })
  resetPassword(@Body() dto: ResetPasswordRequestDto, @Headers('x-device-id') device?: string) {
    return this.authService.resetPassword(dto, deviceKeyOf(device));
  }

  @Get('me')
  @OAuthOpen()
  @ApiBearerAuth()
  @ApiOkResponse({ type: AuthProfileDto })
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.me(user.id);
  }

  @Patch('me')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Edit your own profile: name, phone number, birthday' })
  @ApiOkResponse({ type: AuthProfileDto })
  updateMe(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateMyProfileRequestDto) {
    return this.authService.updateMe(user, dto);
  }

  @Post('me/password')
  @HttpCode(HttpStatus.OK)
  @Throttle(authRateLimit)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Change your password; every other session is signed out and a new one is returned' })
  @ApiOkResponse({ type: AuthSessionDto })
  changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangeMyPasswordRequestDto,
    @Headers('x-device-id') device?: string,
  ) {
    return this.authService.changePassword(user.id, dto, deviceKeyOf(device));
  }
}

/** The member's install (X-Device-Id, a UUID v4) a session is opened on; anything else is ignored. */
function deviceKeyOf(header?: string): string | undefined {
  return header && isUUID(header, 4) ? header : undefined;
}
