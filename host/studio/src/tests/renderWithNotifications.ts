import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { NotificationProvider } from "../components/Notifications";

export const renderWithNotifications = (ui: ReactElement) => render(ui, { wrapper: NotificationProvider });
